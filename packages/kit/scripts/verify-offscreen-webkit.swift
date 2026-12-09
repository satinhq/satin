import Cocoa
import WebKit

let dir = CommandLine.arguments[1]
let names = Array(CommandLine.arguments.dropFirst(2))
let pp = try! String(contentsOfFile: dir + "/pp.js", encoding: .utf8)
let cases = try! String(contentsOfFile: dir + "/cases.js", encoding: .utf8)
let html = """
<!doctype html>
<meta name=viewport content='width=device-width'>
<style>body{margin:0}</style>
<body></body>
<script>\(pp)</script>
<script>\(cases)</script>
"""

class Runner: NSObject, WKNavigationDelegate {
  var wv: WKWebView!
  var win: NSWindow!
  var idx = 0

  func start() {
    win = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 390, height: 844),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 390, height: 844))
    win.contentView = wv
    win.alphaValue = 0.01
    win.orderFrontRegardless()
    wv.navigationDelegate = self
    wv.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    next()
  }

  func snap(_ cb: @escaping (Data) -> Void) {
    let cfg = WKSnapshotConfiguration()
    cfg.rect = NSRect(x: 0, y: 0, width: 390, height: 844)
    wv.takeSnapshot(with: cfg) { img, _ in
      let rep = NSBitmapImageRep(data: img!.tiffRepresentation!)!
      let cg = rep.cgImage!
      let w = cg.width
      let h = cg.height
      var buf = Data(count: w * h * 4)
      buf.withUnsafeMutableBytes { p in
        let ctx = CGContext(
          data: p.baseAddress,
          width: w,
          height: h,
          bitsPerComponent: 8,
          bytesPerRow: w * 4,
          space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
      }
      cb(buf)
    }
  }

  func next() {
    if idx >= names.count { exit(0) }
    let name = names[idx]
    idx += 1
    wv.evaluateJavaScript("setupCase('\(name)')") { r, e in
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.20) {
        self.snap { before in
          self.wv.evaluateJavaScript("mutateCase()") { r2, e2 in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.20) {
              self.snap { after in
                var diff = 0
                let n = min(before.count, after.count) / 4
                before.withUnsafeBytes { pa in
                  after.withUnsafeBytes { pb in
                    for i in 0..<n {
                      if pa[i * 4] != pb[i * 4]
                        || pa[i * 4 + 1] != pb[i * 4 + 1]
                        || pa[i * 4 + 2] != pb[i * 4 + 2]
                      {
                        diff += 1
                      }
                    }
                  }
                }
                let payload = (r2 as? String) ?? (r as? String) ?? "{\"error\":\"\(String(describing: e))\"}"
                let mutErr = e2.map { String(describing: $0) } ?? ""
                print("RESULT|\(payload)|\(diff)|\(n)|\(mutErr)")
                fflush(stdout)
                self.next()
              }
            }
          }
        }
      }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let runner = Runner()
runner.start()
app.run()
