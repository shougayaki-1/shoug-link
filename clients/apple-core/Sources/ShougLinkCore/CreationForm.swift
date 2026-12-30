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

        func canRetry(at now: ContinuousClock.Instant) -> Bool {
            // Match Web's one-hour buffer before Core's 24-hour retention expires.
            let age = began.duration(to: now)
            return age >= .zero && age < .seconds(23 * 60 * 60)
        }
    }

    private var pending: [Intent: Attempt] = [:]

    var count: Int { pending.count }
    var newestFirst: [CreateLink] { pending.values.sorted { $0.began > $1.began }.map(\.input) }
    func original(for input: CreateLink) -> Attempt? { pending[Intent(input)] }
    func contains(_ input: CreateLink) -> Bool { original(for: input) != nil }

    mutating func attempt(for input: CreateLink, now: ContinuousClock.Instant = .now) throws -> Attempt {
        let intent = Intent(input)
        if let entry = pending[intent] {
            guard entry.canRetry(at: now) else { throw LinkError.retryExpired }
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
    public var destination: String { didSet { error = nil; destinationBeforeEdit = nil } }
    private var destinationBeforeEdit: String?
    public var slug: String { didSet { error = nil } }
    public var title: String { didSet { error = nil } }
    public private(set) var sending = false
    // The 201 receipt confirms the short URL, but does not echo the submitted title.
    // Keep the name from that specific attempt with the result, never with a later draft.
    private var receipt: (link: ShortLink, sentTitle: String?)?
    public var result: ShortLink? { receipt?.link }
    public var sentTitle: String? { receipt?.sentTitle }
    public private(set) var error: LinkError?
    private var pending = CreationKeys()
    // While reviewing a retry, leave unrelated, possibly incomplete edits untouched.
    private var review: (input: CreateLink, hasDraft: Bool)?

    public init(_ initial: CreateLink? = nil) {
        destination = initial?.destinationUrl ?? ""
        slug = initial?.slug ?? ""
        title = initial?.title ?? ""
    }

    public var input: CreateLink? {
        retryReview ?? (try? CreateLink(destination: destination, slug: slug, title: title))
    }
    /// Local form feedback only. The normal submission path still checks the original CreateLink contract.
    public var inputIssue: CreationInputIssue? {
        guard retryReview == nil, result == nil else { return nil }
        do {
            _ = try CreationInputIssue.validated(destination: destination, slug: slug, title: title)
            return nil
        } catch { return error }
    }

    public var destinationEdits: [DestinationEdit] {
        guard !sending, retryReview == nil, result == nil else { return [] }
        return DestinationSuffix(destination)?.edits ?? []
    }

    public var canUndoDestinationEdit: Bool {
        !sending && retryReview == nil && result == nil && destinationBeforeEdit != nil
    }

    public func canRestoreSharedDestination(_ original: String) -> Bool {
        !sending && retryReview == nil && result == nil && !destination.utf8.elementsEqual(original.utf8)
            && !(canUndoDestinationEdit && destinationBeforeEdit?.utf8.elementsEqual(original.utf8) == true)
    }

    /// Explicit editing only: no link reads, publication, clipboard access or changes to stored attempts.
    public func editDestination(_ edit: DestinationEdit) {
        guard !sending, retryReview == nil, result == nil,
              let parts = DestinationSuffix(destination), parts.edits.contains(edit) else { return }
        let original = destinationBeforeEdit ?? destination
        destination = parts.removing(edit)
        destinationBeforeEdit = original
    }

    public func undoDestinationEdit() {
        guard canUndoDestinationEdit, let original = destinationBeforeEdit else { return }
        destination = original
    }

    public var unconfirmedInputs: [CreateLink] { sending ? [] : pending.newestFirst }
    public var unconfirmed: CreateLink? { unconfirmedInputs.first }
    public var unconfirmedCount: Int { sending ? 0 : pending.count }
    public var hasUnconfirmed: Bool { unconfirmedCount > 0 }
    public var retrying: Bool { hasUnconfirmed && input.map(pending.contains) == true }
    public var retryReview: CreateLink? { review?.input }
    public var hasDraft: Bool { review?.hasDraft == true }

    public func restoreUnconfirmed(_ selection: CreateLink? = nil) {
        guard !sending, let selection = selection ?? unconfirmed,
              let attempt = pending.original(for: selection) else { return }
        let editing = result == nil && !retrying && (!destination.isEmpty || !slug.isEmpty || !title.isEmpty)
        review = (attempt.input, hasDraft || editing)
        if !hasDraft {
            destination = attempt.input.destinationUrl
            slug = attempt.input.slug ?? ""
            title = attempt.input.title ?? ""
        }
        receipt = nil
        error = attempt.canRetry(at: .now) ? nil : .retryExpired
    }

    public func resumeDraft() {
        guard !sending, review != nil else { return }
        review = nil
        receipt = nil
        error = nil
    }

    public func another() {
        guard !sending, !hasDraft else { return }
        review = nil
        receipt = nil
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
            let link = try await client.create(attempt.input, key: attempt.id)
            if review == nil { destinationBeforeEdit = nil }
            receipt = (link, attempt.input.title)
            pending.complete(input)
            if !hasDraft { review = nil }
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
