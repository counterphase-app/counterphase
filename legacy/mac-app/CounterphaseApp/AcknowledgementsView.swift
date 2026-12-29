import SwiftUI

struct AcknowledgementsCommand: View {
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Button("Acknowledgements…") { openWindow(id: AcknowledgementsView.windowID) }
    }
}

struct AcknowledgementsView: View {
    static let windowID = "acknowledgements"

    private static let notices = Bundle.main.url(forResource: "THIRD_PARTY_NOTICES", withExtension: nil)
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    var body: some View {
        ScrollView {
            if let notices = Self.notices {
                Text(verbatim: notices)
                    .font(.system(.body, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(24)
            } else {
                Text("The third-party notices could not be opened.")
                    .foregroundStyle(.secondary)
                    .padding(24)
            }
        }
    }
}
