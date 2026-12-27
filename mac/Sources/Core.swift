// The part of the Mac app that talks to the site and reads Winamax's folder.
// No windows in here, so mac/Tests can run it against a pretend server.
//
// It logs in and uploads through the site's own public routes, the same ones the
// web page uses (online/functions/login.ts and import.ts). Which file belongs to
// which account, and the size of a batch, follow src/lib/importer.ts: change one
// and change the other.
import Foundation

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
}

enum Winamax {
    /// The same place on every Mac.
    static let accounts = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/winamax/documents/accounts", isDirectory: true)

    /// Every hand history under `root`, newest first. Reads names, sizes and dates only.
    static func files(in root: URL = accounts) throws -> [HandFile] {
        let fm = FileManager.default
        guard fm.fileExists(atPath: root.path) else {
            throw AppError(message: "No Winamax folder on this Mac. Open Winamax and play a hand first.")
        }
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

// MARK: - the site

struct SyncResult {
    var sent = 0
    /// Hands in the account after the upload, when the server says.
    var hands: Int?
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

    /// `store` is the folder the login is kept in.
    init(base: URL = Site.address, store: URL) {
        self.base = base
        sessionFile = store.appendingPathComponent("session")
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
        let plan = try await call("api/import", ["manifest": manifest])
        // Files the account has no room for are not in `need`; `cap` says so in words.
        func readCap(_ answer: [String: Any]) {
            guard let cap = answer["cap"] as? [String: Any] else { return }
            result.note = cap["note"] as? String
            result.full = (cap["leftOutRecent"] as? Int ?? 0) > 0
        }
        readCap(plan)
        let wanted = Set(plan["need"] as? [String] ?? [])
        let need = files.filter { wanted.contains($0.key) }
        guard !need.isEmpty else { return result }

        progress(0, need.count)
        var batch: [String: String] = [:]
        var bytes = 0
        var unread = 0
        func send(final: Bool) async throws {
            let r = try await call("api/import", ["files": batch, "final": final])
            result.sent += batch.count
            result.hands = r["hands"] as? Int ?? result.hands
            readCap(r)
            progress(result.sent, need.count)
            batch = [:]
            bytes = 0
        }
        for file in need {
            // One file that cannot be read must not stop the others. It is said at the end.
            guard let data = try? Data(contentsOf: file.url) else {
                unread += 1
                continue
            }
            if bytes > 0, bytes + data.count > Site.batchBytes { try await send(final: false) }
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
