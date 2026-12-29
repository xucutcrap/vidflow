// Run a pure drawing adapter with no host functions, filesystem or network bindings.
import Foundation
import JavaScriptCore

guard let context = JSContext(),
      let source = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8),
      let payload = try JSONSerialization.jsonObject(with: Data(source.utf8)) as? [String:Any],
      let program = payload["program"] as? String,
      let input = payload["input"] as? [String:Any] else { exit(2) }
context.exceptionHandler = { _, exception in
    FileHandle.standardError.write(Data((exception?.toString() ?? "绘图脚本错误").prefix(500).utf8))
}
context.setObject(input, forKeyedSubscript: "input" as NSString)
guard let response = context.evaluateScript("\"use strict\";\n" + program + "\nJSON.stringify(storyboard(input))"),
      response.isString, let json = response.toString(), json.utf8.count < 8_000_000 else { exit(3) }
FileHandle.standardOutput.write(Data(json.utf8))
