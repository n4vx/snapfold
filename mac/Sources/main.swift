// Snapfold Sync, the Mac app: a spade in the menu bar that uploads new Winamax and CoinPoker hands.
//
// It does nothing until "Sync now" is clicked: no timer, no watching the folder.
// People play poker on this Mac while it is open.
//
// It reads two folders (Winamax's hand histories and CoinPoker's log), and sends new
// hands to the person's Snapfold account. It writes only its login and its settings.
import AppKit
import ServiceManagement
import UserNotifications

@MainActor
final class App: NSObject, NSApplicationDelegate {
    private let store = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Snapfold", isDirectory: true)
    private lazy var site = Site(store: store)
    private let prefs = UserDefaults.standard
    private var item: NSStatusItem!
    private let headline = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let detail = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let syncItem = NSMenuItem(title: "Sync now", action: #selector(syncNow), keyEquivalent: "")
    private let loginItem = NSMenuItem(title: "Open when I log in to this Mac", action: #selector(toggleLogin), keyEquivalent: "")
    private let accountItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let outItem = NSMenuItem(title: "", action: #selector(logInOrOut), keyEquivalent: "")
    private var login: LoginWindow?
    private var syncing = false
    private var problem: String?

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        refresh()
        if !site.loggedIn { logIn() }
    }

    /// Opened again while running: show something, or it looks broken.
    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if site.loggedIn { item.button?.performClick(nil) } else { logIn() }
        return false
    }

    // MARK: menu

    private func buildMenu() {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.image = NSImage(systemSymbolName: "suit.spade.fill", accessibilityDescription: "Snapfold")
        item.button?.imagePosition = .imageLeading
        let menu = NSMenu()
        menu.autoenablesItems = false
        headline.isEnabled = false
        detail.isEnabled = false
        accountItem.isEnabled = false
        let open = NSMenuItem(title: "Open Snapfold", action: #selector(openSite), keyEquivalent: "")
        let source = NSMenuItem(title: "Source code", action: #selector(openSource), keyEquivalent: "")
        let version = NSMenuItem(title: "Snapfold Sync \(appVersion)", action: nil, keyEquivalent: "")
        version.isEnabled = false
        let quit = NSMenuItem(title: "Quit Snapfold Sync", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        for i in [headline, detail, .separator(), syncItem, open, .separator(), loginItem, .separator(),
                  accountItem, outItem, .separator(), source, version, quit] {
            if i.action != nil, i !== quit { i.target = self }
            menu.addItem(i)
        }
        item.menu = menu
    }

    private func refresh(_ progress: String? = nil) {
        let inside = site.loggedIn
        if let progress {
            headline.title = progress
        } else if !inside {
            headline.title = "Log in to start"
        } else {
            headline.title = problem ?? (prefs.string(forKey: "outcome") ?? "Not synced yet")
        }
        if let last = prefs.object(forKey: "last") as? Date, inside {
            detail.title = "Last sync: " + last.formatted(date: .abbreviated, time: .shortened)
            detail.isHidden = false
        } else {
            detail.isHidden = true
        }
        item.button?.title = problem != nil && !syncing && inside ? " !" : ""
        syncItem.isEnabled = inside && !syncing
        loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
        accountItem.title = prefs.string(forKey: "email") ?? "Logged in"
        accountItem.isHidden = !inside
        outItem.title = inside ? "Log out" : "Log in…"
        outItem.isEnabled = !syncing
    }

    @objc private func openSource() {
        NSWorkspace.shared.open(URL(string: "https://github.com/n4vx/snapfold/tree/main/mac")!)
    }

    @objc private func openSite() { NSWorkspace.shared.open(Site.address) }

    @objc private func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
            else { try SMAppService.mainApp.register() }
        } catch {
            tell("Could not change that", "Move Snapfold Sync to your Applications folder, open it from there, and try again.")
        }
        refresh()
    }

    // MARK: account

    @objc private func logInOrOut() {
        guard site.loggedIn else { return logIn() }
        site.forget()
        for key in ["email", "last", "outcome"] { prefs.removeObject(forKey: key) }
        problem = nil
        refresh()
    }

    private func logIn() {
        if login == nil {
            login = LoginWindow(site: site) { [weak self] email in
                guard let self else { return }
                self.login = nil
                self.prefs.set(email, forKey: "email")
                self.problem = nil
                UNUserNotificationCenter.current().requestAuthorization(options: [.alert]) { _, _ in }
                self.refresh()
                // Shows him where "Sync now" is.
                self.item.button?.performClick(nil)
            }
        }
        login?.show()
    }

    // MARK: sync

    @objc private func syncNow() {
        Task { await sync() }
    }

    private func sync() async {
        guard !syncing else { return }
        syncing = true
        problem = nil
        refresh("Looking for new hands…")
        var trouble: [String] = []
        do {
            // Away from the menu, and gently: he may be playing.
            // Trouble with one site must not hold back the other's hands. It is said at the end.
            let store = self.store
            let (files, said) = await Task.detached(priority: .utility) { () -> ([HandFile], [String]) in
                var files: [HandFile] = [], trouble: [String] = []
                do { files += try Winamax.files() } catch { trouble.append(error.localizedDescription) }
                do {
                    let cp = try CoinPoker.files(secret: CoinPoker.secret(in: store))
                    files += cp.files
                    if let s = cp.skipped { trouble.append(s) }
                } catch { trouble.append(error.localizedDescription) }
                return (files, trouble)
            }.value
            trouble = said
            if files.isEmpty { throw trouble.isEmpty ? AppError(message: "No Winamax or CoinPoker hands on this Mac yet. Play a hand first.") : AppError(message: trouble.removeFirst()) }
            let r = try await site.upload(files) { done, all in
                Task { @MainActor in
                    guard self.syncing else { return }
                    self.item.button?.title = " \(all == 0 ? 100 : done * 100 / all)%"
                    self.headline.title = "Uploading: \(done) of \(all) files"
                }
            }
            prefs.set(Date(), forKey: "last")
            var words = r.sent == 0 ? "Up to date" : "\(r.sent) new file\(r.sent == 1 ? "" : "s") uploaded"
            if let hands = r.hands { words += ", \(hands.formatted()) hands in your account" }
            if r.unread > 0 { words += ". \(r.unread) CoinPoker hand\(r.unread == 1 ? "" : "s") left out (bomb pots, for example)" }
            // Not read at all is a problem to see from the menu bar; a hand left out is a remark.
            if files.allSatisfy({ $0.text == nil }), !trouble.isEmpty { problem = trouble.joined(separator: " ") }
            if !trouble.isEmpty { words += ". " + trouble.joined(separator: " ") }
            prefs.set(words, forKey: "outcome")
            if r.full, let note = r.note {
                problem = "Your Snapfold account is full"
                notify(note)
            } else if r.sent > 0 || problem != nil { notify([words.hasSuffix(".") ? words : words + ".", r.note].compactMap { $0 }.joined(separator: " ")) }
        } catch {
            problem = ([error.localizedDescription] + trouble).joined(separator: " ")
            if (error as? AppError)?.loggedOut == true { site.forget() }
            notify(problem!)
        }
        syncing = false
        refresh()
        if !site.loggedIn { logIn() }
    }

    private func notify(_ text: String) {
        let c = UNMutableNotificationContent()
        c.title = "Snapfold Sync"
        c.body = text
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
    }

    private func tell(_ title: String, _ text: String) {
        let a = NSAlert()
        a.messageText = title
        a.informativeText = text
        NSApp.activate(ignoringOtherApps: true)
        a.runModal()
    }
}

MainActor.assumeIsolated {
    let delegate = App()
    let app = NSApplication.shared
    app.delegate = delegate
    app.setActivationPolicy(.accessory)
    withExtendedLifetime(delegate) { app.run() }
}
