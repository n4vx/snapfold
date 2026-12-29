// The part of the Mac app that talks to the site and reads the hands on this Mac.
// No windows in here, so mac/Tests can run it against a pretend server.
//
// It logs in and uploads through the site's own public routes, the same ones the
// web page uses (online/functions/login.ts and import.ts). Which file belongs to
// which account, and the size of a batch, follow src/lib/importer.ts: change one
// and change the other.
import CryptoKit
import Foundation
import JavaScriptCore

struct AppError: LocalizedError {
    let message: String
    /// The session is gone: the person has to log in again.
    var loggedOut = false
    var errorDescription: String? { message }
}

// MARK: - the hands on this Mac

struct HandFile {
    /// `<Winamax account>/<file name>`, how the server names it.
    let key: String
    let url: URL
    let size: Int
    let modified: Date
    /// Set when the hands are not a file of their own (CoinPoker), with a mark of their content.
    var text: String?
    var mark: String?
}

enum Winamax {
    /// The same place on every Mac.
    static let accounts = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/winamax/documents/accounts", isDirectory: true)

    /// Every hand history under `root`, newest first. Reads names, sizes and dates only.
    static func files(in root: URL = accounts) throws -> [HandFile] {
        let fm = FileManager.default
        guard fm.fileExists(atPath: root.path) else { return [] }
        var out: [HandFile] = []
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
        do {
            for account in try fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: .skipsHiddenFiles) {
                let history = account.appendingPathComponent("history", isDirectory: true)
                guard fm.fileExists(atPath: history.path) else { continue }
                for file in try fm.contentsOfDirectory(at: history, includingPropertiesForKeys: keys, options: .skipsHiddenFiles)
                where file.pathExtension == "txt" {
                    let v = try file.resourceValues(forKeys: Set(keys))
                    guard v.isRegularFile == true, let size = v.fileSize else { continue }
                    out.append(HandFile(
                        key: "\(account.lastPathComponent)/\(file.lastPathComponent)",
                        url: file, size: size, modified: v.contentModificationDate ?? .distantPast))
                }
            }
        } catch {
            throw AppError(message: "Could not read the Winamax folder: \(error.localizedDescription)")
        }
        return out.sorted { $0.modified > $1.modified }
    }
}

/// CoinPoker's app keeps no hand histories, only a log of what its tables showed.
/// coinpoker-log.js picks the finished hands out of it, on this Mac; the log itself
/// is never sent. The app starts a new log now and then and drops the oldest, so
/// hands are only here for a while.
enum CoinPoker {
    static let logs = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Logs/CoinPoker", isDirectory: true)
    static let script = Bundle.main.url(forResource: "coinpoker-log", withExtension: "js")

    /// `skipped` is what could not be read, in words, for the person to be told.
    static func files(in folder: URL = logs, script: URL? = script, secret: String) throws -> (files: [HandFile], skipped: String?) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: folder.path) else { return ([], nil) }
        let failed = AppError(message: "Could not read CoinPoker's hands on this Mac.")
        guard let script, let source = try? String(contentsOf: script, encoding: .utf8), let js = JSContext() else { throw failed }
        js.evaluateScript(source)
        let key = SymmetricKey(data: Data(secret.utf8))
        let code: @convention(block) (String) -> String = { text in
            HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: key).prefix(4).map { String(format: "%02x", $0) }.joined()
        }
        guard let log = js.objectForKeyedSubscript("coinPokerLog")?.call(withArguments: [JSValue(object: code, in: js) as Any]), log.isObject else { throw failed }
        guard let found = try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey]) else { throw failed }
        var unread = 0
        // main.log is the one being written; older ones are main.<n>.log, usually packed.
        let parts = found
            .filter { $0.lastPathComponent.range(of: #"^main(\.\d+)?\.log(\.gz)?$"#, options: .regularExpression) != nil }
            .map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast) }
            .sorted { $0.1 < $1.1 }
        for (url, _) in parts {
            autoreleasepool {
                // One log that cannot be read must not lose the others.
                guard let data = url.pathExtension == "gz" ? unpack(url) : try? Data(contentsOf: url) else {
                    unread += 1
                    _ = log.invokeMethod("gap", withArguments: [])
                    return
                }
                _ = log.invokeMethod("add", withArguments: [String(decoding: data, as: UTF8.self)])
            }
        }
        guard let texts = log.invokeMethod("files", withArguments: [])?.toDictionary() as? [String: String], js.exception == nil else { throw failed }
        let odd = Int(log.invokeMethod("skipped", withArguments: [])?.toInt32() ?? 0)
        let skipped = [
            unread > 0 ? "\(unread) of CoinPoker's log files could not be read." : nil,
            odd > 0 ? "\(odd) CoinPoker hand\(odd == 1 ? "" : "s") in the log could not be read." : nil,
        ].compactMap { $0 }.joined(separator: " ")
        let files = texts.map { name, text in
            HandFile(key: "coinpoker/\(name)", url: folder, size: text.utf8.count, modified: parts.last?.1 ?? .distantPast, text: text,
                     mark: js.objectForKeyedSubscript("coinPokerMark")?.call(withArguments: [text])?.toString())
        }.sorted { $0.key > $1.key }
        return (files, skipped.isEmpty ? nil : skipped)
    }

    /// Mixed into the codes that stand for other players, so nobody can test a name against
    /// one. Made once and kept: a new one would make every hand look changed.
    static func secret(in store: URL) -> String {
        let file = store.appendingPathComponent("coinpoker-secret")
        if let kept = try? String(contentsOf: file, encoding: .utf8), !kept.isEmpty { return kept }
        let new = UUID().uuidString
        let fm = FileManager.default
        try? fm.createDirectory(at: store, withIntermediateDirectories: true)
        fm.createFile(atPath: file.path, contents: Data(new.utf8), attributes: [.posixPermissions: 0o600])
        return new
    }

    private static func unpack(_ url: URL) -> Data? {
        let p = Process(), out = Pipe()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/gunzip")
        p.arguments = ["-c", url.path]
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        guard (try? p.run()) != nil else { return nil }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return p.terminationStatus == 0 ? data : nil
    }
}

// MARK: - the site

struct SyncResult {
    /// Files that brought something new.
    var sent = 0
    /// Hands in the account after the upload, when the server says.
    var hands: Int?
    /// CoinPoker hands sent just now that the server could not read (bomb pots, for example).
    var unread = 0
    /// Anything the server wants the person told.
    var note: String?
    /// The account is full: new hands were turned away.
    var full = false
}

final class Site {
    static let address = URL(string: "https://snapf0ld.app")!
    static let sessionCookie = "snapfold_session"
    /// A request may carry about this many bytes of hands: the server's own ceiling is a little above.
    static let batchBytes = 3_000_000

    let base: URL
    private let session: URLSession
    private let sessionFile: URL
    /// Which CoinPoker files this account has taken, by mark.
    private let takenFile: URL

    /// `store` is the folder the login is kept in.
    init(base: URL = Site.address, store: URL) {
        self.base = base
        sessionFile = store.appendingPathComponent("session")
        takenFile = store.appendingPathComponent("coinpoker-sent.json")
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 120
        config.httpAdditionalHeaders = ["User-Agent": "Snapfold-Mac/\(appVersion)"]
        session = URLSession(configuration: config)
        if let value = try? String(contentsOf: sessionFile, encoding: .utf8), !value.isEmpty { setSession(value) }
    }

    var loggedIn: Bool { sessionValue != nil }

    private var sessionValue: String? {
        session.configuration.httpCookieStorage?.cookies(for: base)?.first { $0.name == Site.sessionCookie }?.value
    }

    private func setSession(_ value: String) {
        var p: [HTTPCookiePropertyKey: Any] = [.name: Site.sessionCookie, .value: value, .domain: base.host!, .path: "/"]
        if base.scheme == "https" { p[.secure] = "TRUE" }
        if let c = HTTPCookie(properties: p) { session.configuration.httpCookieStorage?.setCookie(c) }
    }

    /// The server renews the session now and then, so it is written after every answer that changed it.
    /// Only this Mac user can read the file.
    private func keepSession() {
        guard let value = sessionValue, value != (try? String(contentsOf: sessionFile, encoding: .utf8)) else { return }
        let fm = FileManager.default
        try? fm.createDirectory(at: sessionFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? fm.removeItem(at: sessionFile)
        fm.createFile(atPath: sessionFile.path, contents: Data(value.utf8), attributes: [.posixPermissions: 0o600])
    }

    func forget() {
        session.configuration.httpCookieStorage?.removeCookies(since: .distantPast)
        try? FileManager.default.removeItem(at: sessionFile)
        try? FileManager.default.removeItem(at: takenFile)
    }

    private func call(_ path: String, _ body: [String: Any]? = nil) async throws -> [String: Any] {
        var req = URLRequest(url: base.appendingPathComponent(path))
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body, options: .withoutEscapingSlashes)
        }
        let data: Data, res: URLResponse
        do {
            (data, res) = try await session.data(for: req)
        } catch {
            throw AppError(message: "Could not reach Snapfold. Is this Mac online?")
        }
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard status == 200, let json else {
            let said = json?["error"] as? String
            if status == 401, !path.hasSuffix("login") {
                throw AppError(message: "You are logged out. Log in again.", loggedOut: true)
            }
            throw AppError(message: said ?? "Snapfold answered with an error (\(status)). Try again later.")
        }
        keepSession()
        return json
    }

    // Logging in: a 6-digit code by email, as on the site.

    func sendCode(to email: String) async throws {
        _ = try await call("api/login", ["action": "send", "email": email])
    }

    func verify(email: String, code: String) async throws {
        _ = try await call("api/login", ["action": "verify", "email": email, "code": code])
        guard loggedIn else { throw AppError(message: "Snapfold did not log you in. Try again.") }
    }

    func email() async throws -> String? { try await call("api/account")["email"] as? String }

    /// Ask what the server lacks, then send only that. `progress` gets (files sent, files to send).
    func upload(_ files: [HandFile], progress: @escaping (Int, Int) -> Void) async throws -> SyncResult {
        var result = SyncResult()
        guard !files.isEmpty else { return result }
        let manifest = Dictionary(files.map { ($0.key, $0.size) }, uniquingKeysWith: { a, _ in a })
        let marks = Dictionary(files.compactMap { f in f.mark.map { (f.key, $0) } }, uniquingKeysWith: { a, _ in a })
        // A CoinPoker file is stored together with what was uploaded by hand, so it can differ
        // from the server's for ever. One already taken as it is now is not offered again.
        let taken = (try? JSONDecoder().decode([String: String].self, from: Data(contentsOf: takenFile))) ?? [:]
        let offered = files.filter { $0.mark == nil || taken[$0.key] != $0.mark }
        guard !offered.isEmpty else { return result }
        let sizes = manifest.filter { key, _ in offered.contains { $0.key == key } }
        let plan = try await call("api/import", ["manifest": sizes, "marks": marks])
        // Files the account has no room for are not in `need`; `cap` says so in words.
        func readCap(_ answer: [String: Any]) {
            guard let cap = answer["cap"] as? [String: Any] else { return }
            result.note = cap["note"] as? String
            result.full = (cap["leftOutRecent"] as? Int ?? 0) > 0
        }
        readCap(plan)
        let wanted = Set(plan["need"] as? [String] ?? [])
        let need = offered.filter { wanted.contains($0.key) }
        // What the server did not ask for it already has, unless there was no room.
        var now = taken
        func keepTaken() {
            try? JSONEncoder().encode(now).write(to: takenFile, options: .atomic)
        }
        if result.note == nil { for f in offered where !wanted.contains(f.key) { now[f.key] = f.mark } }
        guard !need.isEmpty else {
            keepTaken()
            return result
        }

        var done = 0
        progress(0, need.count)
        var batch: [String: String] = [:]
        var bytes = 0
        var unread = 0
        func send(final: Bool) async throws {
            let r = try await call("api/import", ["files": batch, "final": final])
            done += batch.count
            result.sent += r["added"] as? Int ?? batch.count
            result.hands = r["hands"] as? Int ?? result.hands
            if batch.keys.contains(where: { $0.hasPrefix("coinpoker/") }) { result.unread += r["unread"] as? Int ?? 0 }
            readCap(r)
            if r["cap"] == nil { for key in batch.keys { now[key] = marks[key] } }
            keepTaken()
            progress(done, need.count)
            batch = [:]
            bytes = 0
        }
        for file in need {
            // One file that cannot be read must not stop the others. It is said at the end.
            guard let data = file.text.map({ Data($0.utf8) }) ?? (try? Data(contentsOf: file.url)) else {
                unread += 1
                continue
            }
            // CoinPoker's go by themselves: what the server cannot read is then theirs.
            let other = batch.keys.first.map { $0.hasPrefix("coinpoker/") != file.key.hasPrefix("coinpoker/") } ?? false
            if bytes > 0, other || bytes + data.count > Site.batchBytes { try await send(final: false) }
            batch[file.key] = String(decoding: data, as: UTF8.self)
            bytes += data.count
        }
        if !batch.isEmpty { try await send(final: true) }
        if unread > 0 {
            throw AppError(message: "\(unread) of \(need.count) files could not be read, so they were not uploaded.")
        }
        return result
    }
}

let appVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
