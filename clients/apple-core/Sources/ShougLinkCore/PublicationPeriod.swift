import Foundation

/// A time-based hint from the last list response, never a redirect or access check.
public enum PublicationPeriod: Hashable, Sendable {
    case unknown
    case window(start: Date?, end: Date?)

    public enum Notice: Equatable, Sendable {
        case unknown, upcoming(Date), expired(Date), ends(Date)
    }

    public func notice(at now: Date) -> Notice? {
        guard case let .window(start, end) = self else { return .unknown }
        if let start, now < start { return .upcoming(start) }
        if let end { return now >= end ? .expired(end) : .ends(end) }
        return nil
    }

    private enum Field: String, CodingKey { case startsAt, expiresAt }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Field.self)
        func date(_ field: Field) throws -> Date? {
            // A missing field is not the explicit null emitted for an open boundary.
            if try fields.decodeNil(forKey: field) { return nil }
            let value = try fields.decode(String.self, forKey: field)
            guard value.utf8.count == 24, String(value.suffix(5)).matches(#"\.[0-9]{3}Z"#) else {
                throw LinkError.invalid
            }
            // Foundation normalizes impossible calendar dates, and formatting fractional
            // seconds can round down by 1 ms. Round-trip whole UTC seconds separately.
            let whole = String(value.prefix(19)) + "Z"
            let seconds = try Date.ISO8601FormatStyle().parse(whole)
            guard seconds.timeIntervalSince1970 >= 0, seconds.formatted(.iso8601) == whole,
                  let milliseconds = Int(value.dropLast().suffix(3)) else { throw LinkError.invalid }
            return seconds.addingTimeInterval(Double(milliseconds) / 1_000)
        }

        let start = try date(.startsAt)
        let end = try date(.expiresAt)
        if let start, let end, start >= end { throw LinkError.invalid }
        self = .window(start: start, end: end)
    }
}
