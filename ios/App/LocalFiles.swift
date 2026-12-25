import UniformTypeIdentifiers
import WebKit

/// Serves the page from the app, and gives it a place to keep files:
/// GET, PUT and DELETE on soundboard://app/files/... read and change Documents/Library.
final class LocalFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "soundboard"
    static let home = URL(string: "soundboard://app/index.html")!

    private let pages = Bundle.main.resourceURL!.appending(path: "public", directoryHint: .isDirectory)
    private let files = URL.documentsDirectory.appending(path: "Library", directoryHint: .isDirectory)
    private let disk = DispatchQueue(label: "files")
    private var active = Set<ObjectIdentifier>() // used on the main thread only

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task), request = task.request
        active.insert(id)
        disk.async { [self] in
            let (status, type, body) = answer(request)
            DispatchQueue.main.async { [self] in
                guard active.remove(id) != nil else { return } // the page gave up on it
                let headers = ["Content-Type": type, "Content-Length": String(body.count), "Cache-Control": "no-store"]
                task.didReceive(HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
                task.didReceive(body)
                task.didFinish()
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { active.remove(ObjectIdentifier(task)) }

    private func answer(_ request: URLRequest) -> (Int, String, Data) {
        let parts = request.url!.pathComponents.dropFirst()
        guard !parts.contains("..") else { return (404, "text/plain", Data()) }
        let method = request.httpMethod ?? "GET"
        do {
            if parts.first == "files" {
                let file = parts.dropFirst().reduce(files) { $0.appending(path: $1) }
                switch method {
                case "PUT":
                    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                    guard let body = body(of: request) else { return (400, "text/plain", Data()) }
                    try body.write(to: file, options: .atomic)
                    return (200, "text/plain", Data())
                case "DELETE":
                    if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
                    return (200, "text/plain", Data())
                default:
                    guard FileManager.default.fileExists(atPath: file.path) else { return (404, "text/plain", Data()) }
                    return (200, "application/octet-stream", try Data(contentsOf: file, options: .mappedIfSafe))
                }
            }
            let page = parts.reduce(pages) { $0.appending(path: $1) }
            guard FileManager.default.fileExists(atPath: page.path) else { return (404, "text/plain", Data()) }
            let type = UTType(filenameExtension: page.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            return (200, type, try Data(contentsOf: page))
        } catch {
            return (500, "text/plain", Data(error.localizedDescription.utf8))
        }
    }

    private func body(of request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 1 << 18)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { return nil }
            if count == 0 { return data }
            data.append(buffer, count: count)
        }
    }
}
