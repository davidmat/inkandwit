import Foundation

/// The stack of a crash or a hang as MetricKit writes it, read for one thing: where in the app's own
/// code it was. Names of functions and files are not in it, and nothing else of it is kept.
nonisolated struct CallStack: Decodable {
    struct Thread: Decodable {
        var threadAttributed: Bool?
        var callStackRootFrames: [Frame]?
    }

    struct Frame: Decodable {
        var binaryName: String?
        var offsetIntoBinaryTextSegment: UInt64?
        var address: UInt64?
        var subFrames: [Frame]?

        var spot: Fault.Spot? {
            guard let binaryName, let offsetIntoBinaryTextSegment,
                // A build from Xcode has its code in a library of its own.
                let file = Fault.Spot.File(
                    rawValue: binaryName.replacing(".debug.dylib", with: ""))
            else { return nil }
            var offset = offsetIntoBinaryTextSegment
            // Some versions of iOS write where the file was loaded instead of the distance into it.
            if offset > UInt64(UInt32.max), let address, address >= offset { offset = address - offset }
            return UInt32(exactly: offset).map { Fault.Spot(file: file, offset: $0) }
        }

        /// The first of the app's own on the way down.
        var first: Fault.Spot? { spot ?? below(\.first) }
        /// The last one on the way down.
        var last: Fault.Spot? { below(\.last) ?? spot }

        private func below(_ look: (Frame) -> Fault.Spot?) -> Fault.Spot? {
            for frame in subFrames ?? [] { if let found = look(frame) { return found } }
            return nil
        }
    }

    var callStackPerThread: Bool?
    var callStacks: [Thread]?

    /// The app's own code nearest to where it stopped. The stack of one thread begins there; one that
    /// was put together from samples begins where the thread did.
    static func spot(_ json: Data) -> Fault.Spot? {
        guard let stack = try? JSONDecoder().decode(CallStack.self, from: json),
            let threads = stack.callStacks,
            let thread = threads.first(where: { $0.threadAttributed == true }) ?? threads.first
        else { return nil }
        for frame in thread.callStackRootFrames ?? [] {
            if let spot = stack.callStackPerThread == false ? frame.last : frame.first { return spot }
        }
        return nil
    }
}
