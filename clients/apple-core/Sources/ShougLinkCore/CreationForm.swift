import Foundation
import Observation

/// Local to a single form. Editing a different URL must not discard an uncertain write.
struct CreationKeys {
    private struct Intent: Hashable {
        let destination: Data
        let title: Data
        let slug: String?

        init(_ input: CreateLink) {
            destination = Data((input.expectedDestination ?? input.destinationUrl).utf8)
            title = Data((input.title ?? "").utf8)
            slug = input.slug
        }
    }

    struct Attempt {
        let input: CreateLink
        let id = UUID()
        let began: ContinuousClock.Instant
    }

    private var pending: [Intent: Attempt] = [:]

    var last: CreateLink? { pending.values.max { $0.began < $1.began }?.input }
    func contains(_ input: CreateLink) -> Bool { pending[Intent(input)] != nil }

    mutating func attempt(for input: CreateLink, now: ContinuousClock.Instant = .now) throws -> Attempt {
        let intent = Intent(input)
        if let entry = pending[intent] {
            // Match Web's one-hour buffer before Core's 24-hour retention expires.
            let age = entry.began.duration(to: now)
            guard age >= .zero, age < .seconds(23 * 60 * 60) else { throw LinkError.retryExpired }
            return entry
        }
        let attempt = Attempt(input: input, began: now)
        pending[intent] = attempt
        return attempt
    }

    mutating func complete(_ input: CreateLink) { pending[Intent(input)] = nil }
}

/// The app, extension and desktop panel share submission behavior but never a draft.
@MainActor
@Observable
public final class CreationForm {
    public var destination: String { didSet { error = nil } }
    public var slug: String { didSet { error = nil } }
    public var title: String { didSet { error = nil } }
    public private(set) var sending = false
    public private(set) var result: ShortLink?
    public private(set) var error: LinkError?
    private var pending = CreationKeys()

    public init(_ initial: CreateLink? = nil) {
        destination = initial?.destinationUrl ?? ""
        slug = initial?.slug ?? ""
        title = initial?.title ?? ""
    }

    public var input: CreateLink? { try? CreateLink(destination: destination, slug: slug, title: title) }
    public var unconfirmed: CreateLink? { sending ? nil : pending.last }
    public var hasUnconfirmed: Bool { unconfirmed != nil }
    public var retrying: Bool { hasUnconfirmed && input.map(pending.contains) == true }

    public func restoreUnconfirmed() {
        guard let previous = unconfirmed else { return }
        result = nil
        destination = previous.destinationUrl
        slug = previous.slug ?? ""
        title = previous.title ?? ""
    }

    public func another() {
        guard !sending else { return }
        result = nil
        destination = ""
        slug = ""
        title = ""
    }

    public func submit(using client: LinkClient) async {
        guard !sending, result == nil else { return }
        guard let input else { error = .input; return }
        let previous = pending.contains(input)
        sending = true
        error = nil
        defer { sending = false }
        do {
            let attempt = try pending.attempt(for: input)
            result = try await client.create(attempt.input, key: attempt.id)
            pending.complete(input)
        } catch {
            let failure = error as? LinkError ?? .uncertain
            // A store read or a session change can fail *after* a successful POST.
            // A later rejection cannot establish the outcome of an earlier request either.
            if !previous && [.input, .conflict, .refused, .limited].contains(failure) {
                pending.complete(input)
            }
            self.error = failure
        }
    }
}
