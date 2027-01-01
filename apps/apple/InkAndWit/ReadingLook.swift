import SwiftUI

/// The typefaces a text can be read in: the system's two, and the one Ink & Wit prints in.
enum ReadingFace: String, CaseIterable, Identifiable {
    case newYork, sanFrancisco, spectral
    var id: Self { self }

    var words: String {
        switch self {
        case .newYork: "New York"
        case .sanFrancisco: "San Francisco"
        case .spectral: "Spectral"
        }
    }
}

/// How the member reads, in every text of the app: larger or smaller than the size set on the
/// phone, which the text follows by itself, and in which typeface.
struct ReadingLook: Equatable {
    static let stepKey = "reading-step"
    static let faceKey = "reading-face"
    static let scales = [0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75]
    static let usual = 2

    var step = usual
    var face = ReadingFace.newYork

    var scale: Double { Self.scales[min(max(step, 0), Self.scales.count - 1)] }

    static var kept: ReadingLook {
        let kept = UserDefaults.standard
        return ReadingLook(
            step: kept.object(forKey: stepKey) as? Int ?? usual,
            face: kept.string(forKey: faceKey).flatMap(ReadingFace.init) ?? .newYork)
    }
}

/// The sign in a reader's bar that opens the text's size and typeface, over the text they change.
struct LookButton: View {
    let page: ReaderPage
    @AppStorage(ReadingLook.stepKey) private var step = ReadingLook.usual
    @AppStorage(ReadingLook.faceKey) private var face = ReadingFace.newYork
    @State private var isOpen = false

    private var look: ReadingLook { ReadingLook(step: step, face: face) }

    var body: some View {
        Button("Text size and typeface", systemImage: "textformat.size") { isOpen = true }
            .barSign()
            .popover(isPresented: $isOpen) {
                VStack(spacing: 20) {
                    Stepper(value: $step, in: 0...ReadingLook.scales.count - 1) {
                        LabeledContent("Text size") {
                            Text(look.scale, format: .percent.precision(.fractionLength(0)))
                                .monospacedDigit()
                        }
                    }
                    Picker("Typeface", selection: $face) {
                        ForEach(ReadingFace.allCases) { Text($0.words).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                .padding(20)
                .frame(idealWidth: 340)
                .presentationCompactAdaptation(.popover)
            }
            .onChange(of: look) { page.dress() }
    }
}

/// Finds words in the text, from a reader's More.
struct FindButton: View {
    let page: ReaderPage

    var body: some View {
        Button("Find in the text", systemImage: "text.magnifyingglass") { page.find() }
    }
}
