import SwiftUI

extension API {
    func librarianRuns() async throws -> LibrarianRunList {
        try await send("GET", ["librarian", "runs"])
    }
}

/// What the Librarian's runs did (decision 322). What one cost is no member's to see (decision 767),
/// and the API does not say it.
@Observable
final class RunsModel {
    private let library: Library
    private(set) var list: LibrarianRunList?
    private(set) var failure: Failure?

    init(library: Library) {
        self.library = library
        list = library.kept.last("runs", as: LibrarianRunList.self)
    }

    func load() async {
        do {
            list = try await library.read("runs") { try await library.api.librarianRuns() }
            failure = nil
        } catch let failure as Failure {
            self.failure = failure
        } catch {}
    }
}

extension LibrarianRun {
    /// By the web app's names (`RUN_LABEL` in Membership.tsx).
    private static let names = [
        "compile": String(localized: "Pages written"), "upkeep": String(localized: "Pages tidied"),
        "comment": String(localized: "Comment answered"),
        "chat": String(localized: "Chat answer"), "insights": String(localized: "Insights"),
        "periodicals": String(localized: "Feeds read"),
        "discover": String(localized: "Discovery"), "references": String(localized: "References followed"),
        "pitches": String(localized: "Pitches"),
        "grounding": String(localized: "Pitch check"), "draft": String(localized: "Draft"),
    ]

    var name: String { Self.names[kind] ?? kind.firstLarge }

    /// How it ended, when it did not end well.
    var ending: String? {
        status == "done" ? nil : status == "failed" ? String(localized: "Failed") : heard(status.firstLarge)
    }

    /// What it wrote, and how much of that its sources hold.
    var details: String? {
        let parts = [
            revisions > 0
                ? (revisions == 1
                    ? String(localized: "1 revision") : String(localized: "\(Int(revisions)) revisions"))
                : nil,
            support.map { String(localized: "\(percent($0)) supported") },
            churn.map { String(localized: "\(percent($0)) rewritten") },
        ].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

nonisolated func percent(_ share: Double) -> String {
    share.formatted(.percent.precision(.fractionLength(0)))
}

struct RunsScreen: View {
    @Environment(AppModel.self) private var app

    var body: some View { RunsPage(library: app.library) }
}

private struct RunsPage: View {
    @State private var model: RunsModel

    init(library: Library) { _model = State(wrappedValue: RunsModel(library: library)) }

    var body: some View {
        Loaded(thing: model.list, failure: model.failure, load: model.load) { list in
            List {
                Group {
                    if list.last30Days.runs > 0 { sum(list.last30Days) }
                    Section {
                        if list.runs.isEmpty {
                            Text("No runs yet.").foregroundStyle(Ink.inkMuted)
                        }
                        ForEach(list.runs) { row($0) }
                    } header: {
                        GroupName(String(localized: "Latest runs"))
                    } footer: {
                        Text(
                            "What each run did, and how much of what it wrote is found in the sources it cites."
                        )
                        .groupWords()
                    }
                }
                .raisedRows()
            }
            .foregroundStyle(Ink.ink)
            .onPaper()
            .refreshable { await model.load() }
        }
        .navigationTitle(MorePlace.runs.words)
        .navigationBarTitleDisplayMode(.inline)
        .task { await model.load() }
    }

    private func sum(_ sum: LibrarianRunListLast30Days) -> some View {
        Section(named: String(localized: "The last 30 days")) {
            LabeledContent("Runs", value: "\(Int(sum.runs))")
            if let support = sum.support {
                LabeledContent("Supported by its sources", value: percent(support))
                if sum.unsupported > 0 {
                    LabeledContent("Sentences to check", value: "\(Int(sum.unsupported))")
                }
            }
        }
    }

    private func row(_ run: LibrarianRun) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(run.name)
                if let ending = run.ending {
                    Spacer(minLength: 8)
                    Text(ending).font(.meta).foregroundStyle(Ink.danger)
                }
            }
            Text(
                [
                    Date(timeIntervalSince1970: run.finishedAt / 1000)
                        .formatted(date: .abbreviated, time: .shortened), run.details,
                ].compactMap { $0 }.joined(separator: " · ")
            )
            .font(.meta).foregroundStyle(Ink.inkMuted)
        }
        .accessibilityElement(children: .combine)
    }
}
