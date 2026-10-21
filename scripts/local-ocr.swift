import Foundation
import Vision
import ImageIO

// Local only. No image or text leaves this process.
do {
    guard CommandLine.arguments.count == 2 else { throw NSError(domain: "OCR", code: 1, userInfo: [NSLocalizedDescriptionKey: "Expected one image path"]) }
    let url = URL(fileURLWithPath: CommandLine.arguments[1])
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    let supported = try request.supportedRecognitionLanguages()
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US", "ru-RU"].filter { supported.contains($0) }
    let handler = VNImageRequestHandler(url: url, options: [:])
    try handler.perform([request])
    let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first }
    let output: [String: Any] = ["text": lines.map { $0.string }.joined(separator: "\n"), "confidence": lines.map { Double($0.confidence) }, "languages": request.recognitionLanguages, "engine": "apple_vision"]
    let bytes = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
    FileHandle.standardOutput.write(bytes)
} catch {
    FileHandle.standardError.write(Data(error.localizedDescription.utf8))
    exit(1)
}
