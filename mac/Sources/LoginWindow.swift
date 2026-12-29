// Email, then the 6-digit code: the site's own login, in a small window.
import AppKit

@MainActor
final class LoginWindow: NSObject, NSTextFieldDelegate {
    private let site: Site
    private let done: (String) -> Void
    private let window: NSWindow
    private let title = NSTextField(labelWithString: "")
    private let text = NSTextField(wrappingLabelWithString: "")
    private let field = NSTextField()
    private let error = NSTextField(wrappingLabelWithString: "")
    private let button = NSButton(title: "", target: nil, action: nil)
    private let back = NSButton(title: "Use another email", target: nil, action: nil)
    private var email = ""
    private var askingCode = false
    private var busy = false

    init(site: Site, done: @escaping (String) -> Void) {
        self.site = site
        self.done = done
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 10),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        super.init()
        window.title = "Snapfold Sync"
        window.isReleasedWhenClosed = false
        title.font = .systemFont(ofSize: 17, weight: .bold)
        text.textColor = .secondaryLabelColor
        error.textColor = .systemRed
        field.font = .systemFont(ofSize: 15)
        field.delegate = self
        button.bezelStyle = .rounded
        button.keyEquivalent = "\r"
        button.target = self
        button.action = #selector(go)
        back.isBordered = false
        back.contentTintColor = .linkColor
        back.target = self
        back.action = #selector(startAgain)

        let buttons = NSStackView(views: [button, back])
        buttons.spacing = 14
        let stack = NSStackView(views: [title, text, field, error, buttons])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        let content = window.contentView!
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 22),
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -22),
            content.widthAnchor.constraint(equalToConstant: 380),
            field.widthAnchor.constraint(equalTo: stack.widthAnchor),
            text.widthAnchor.constraint(equalTo: stack.widthAnchor),
            error.widthAnchor.constraint(equalTo: stack.widthAnchor),
        ])
        startAgain()
    }

    func show() {
        if !window.isVisible { window.center() }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(field)
    }

    @objc private func startAgain() {
        askingCode = false
        title.stringValue = "Log in to Snapfold"
        text.stringValue = "Use the email address of your Snapfold account. We send you a 6-digit code."
        field.stringValue = email
        field.placeholderString = "you@example.com"
        field.contentType = nil
        back.isHidden = true
        say(nil)
        update()
        window.makeFirstResponder(field)
    }

    private func askCode() {
        askingCode = true
        title.stringValue = "Check your email"
        text.stringValue = "If \(email) has a Snapfold account, a code is on its way. It works for 10 minutes. Check spam if it does not arrive."
        field.stringValue = ""
        field.placeholderString = "123456"
        field.contentType = .oneTimeCode
        back.isHidden = false
        say(nil)
        update()
        window.makeFirstResponder(field)
    }

    private func say(_ message: String?) {
        error.stringValue = message ?? ""
        error.isHidden = message == nil
    }

    private func update() {
        button.title = busy ? (askingCode ? "Checking…" : "Sending…") : (askingCode ? "Log in" : "Send code")
        button.isEnabled = !busy && !field.stringValue.trimmingCharacters(in: .whitespaces).isEmpty
        field.isEnabled = !busy
        back.isEnabled = !busy
    }

    func controlTextDidChange(_ n: Notification) {
        update()
        if askingCode, !busy, field.stringValue.filter(\.isNumber).count == 6 { go() }
    }

    @objc private func go() {
        guard !busy else { return }
        let typed = field.stringValue.trimmingCharacters(in: .whitespaces)
        guard !typed.isEmpty else { return }
        busy = true
        say(nil)
        update()
        Task {
            do {
                if askingCode {
                    try await site.verify(email: email, code: typed.filter(\.isNumber))
                    busy = false
                    window.close()
                    return done(email)
                }
                email = typed
                try await site.sendCode(to: typed)
                busy = false
                askCode()
            } catch {
                busy = false
                say(error.localizedDescription)
                update()
                window.makeFirstResponder(field)
            }
        }
    }
}
