// Run by mac/build.sh --test against Tests/server.mjs.
import Foundation

func check(_ ok: Bool, _ what: String) {
    print(ok ? "ok   \(what)" : "FAIL \(what)")
    if !ok { exit(1) }
}

let base = URL(string: CommandLine.arguments[1])!
let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("snapfold-test-\(UUID().uuidString)")
let accounts = tmp.appendingPathComponent("accounts")
defer { try? FileManager.default.removeItem(at: tmp) }

func write(_ path: String, _ text: String, age: TimeInterval) throws {
    let url = accounts.appendingPathComponent(path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data(text.utf8).write(to: url)
    try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -age)], ofItemAtPath: url.path)
}

do {
    do { _ = try Winamax.files(in: accounts); check(false, "no folder is an error") } catch { check(true, "no folder is an error") }
    try write("Nova/history/old.txt", "old hand\n", age: 900)
    try write("Nova/history/new €.txt", "\u{FEFF}Pot 2€ KO\n", age: 10)
    try write("Nova/history/notes.pdf", "x", age: 1)
    try write("Rio/history/big1.txt", String(repeating: "a", count: 2_000_000), age: 100)
    try write("Rio/history/big2.txt", String(repeating: "b", count: 2_000_000), age: 200)
    try write("Rio/other/skip.txt", "x", age: 1)
    let files = try Winamax.files(in: accounts)
    check(files.map(\.key) == ["Nova/new €.txt", "Rio/big1.txt", "Rio/big2.txt", "Nova/old.txt"], "only histories, newest first")

    let store = tmp.appendingPathComponent("store")
    let site = Site(base: base, store: store)
    do { _ = try await site.upload(files) { _, _ in }; check(false, "needs a login") }
    catch { check((error as? AppError)?.loggedOut == true, "needs a login") }
    try await site.sendCode(to: "nova@example.com")
    do { try await site.verify(email: "nova@example.com", code: "000000"); check(false, "wrong code") }
    catch { check(error.localizedDescription == "That code is not right.", "a wrong code says so") }
    try await site.verify(email: "nova@example.com", code: "123456")
    check(site.loggedIn, "logged in")
    let mode = try FileManager.default.attributesOfItem(atPath: store.appendingPathComponent("session").path)[.posixPermissions] as? Int
    check(mode == 0o600, "only this user can read the login")

    let again = Site(base: base, store: store)
    let email = try await again.email()
    check(email == "nova@example.com", "the login survives a restart")

    var steps: [Int] = []
    let r = try await again.upload(files) { done, _ in steps.append(done) }
    check(r.sent == 3 && r.hands == 7, "sends only what the server lacks")
    check(r.note == "Older hands were left out." && !r.full, "passes on what the server says was left out")
    let (data, _) = try await URLSession.shared.data(for: { var q = URLRequest(url: base.appendingPathComponent("seen")); q.setValue("snapfold_session=s3cret", forHTTPHeaderField: "Cookie"); return q }())
    let seen = try JSONSerialization.jsonObject(with: data) as! [String: Any]
    let batches = seen["batches"] as! [[String: Any]]
    check(batches.map { $0["n"] as! Int } == [2, 1] && batches.map { $0["final"] as! Bool } == [false, true], "big uploads go in parts, the last one marked")
    let sizes = seen["stored"] as! [String: Int]
    check(files.allSatisfy { sizes[$0.key] == $0.size }, "every byte arrives, accents and all")
    let second = try await again.upload(files) { _, _ in }
    check(second.sent == 0, "a second sync sends nothing")

    again.forget()
    check(!again.loggedIn && !Site(base: base, store: store).loggedIn, "logging out forgets the login")
    print("all passed")
} catch {
    print("FAIL \(error)")
    exit(1)
}
