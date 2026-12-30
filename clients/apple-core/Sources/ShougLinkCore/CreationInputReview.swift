import Foundation

/// Present a repair instruction without echoing private input or changing what the API accepts.
public enum CreationInputIssue: LocalizedError, Equatable, Sendable {
    case destinationMissing, destination, name, slug

    public var errorDescription: String? {
        switch self {
        case .destinationMissing: "転送先URLを入力してください。"
        case .destination: "転送先には、https:// または http:// で始まる1件のWeb URLを入力してください。"
        case .name: "名前は改行せず、512文字分（UTF-16）以内にしてください。"
        case .slug: "スラッグは半角英数字で始め、英数字・ハイフン・下線の64文字以内にしてください。"
        }
    }

    public static func validated(destination: String, slug: String, title: String) throws(CreationInputIssue) -> CreateLink {
        do {
            return try CreateLink(destination: destination, slug: slug, title: title)
        } catch {
            // Use the existing contract itself; field hints must not introduce a second validator.
            if destination.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw Self.destinationMissing }
            if (try? CreateLink(destination: destination)) == nil { throw Self.destination }
            if (try? CreateLink(destination: destination, title: title)) == nil { throw Self.name }
            throw Self.slug
        }
    }
}

public enum DestinationEdit: CaseIterable, Sendable {
    case removeQuery, removeFragment, removeBoth

    public var label: String {
        switch self {
        case .removeQuery: "パラメータ（?）を外す"
        case .removeFragment: "ページ内の位置（#）を外す"
        case .removeBoth: "両方を外す"
        }
    }
}

/// Work on delimiters in the original UTF-8, not a decoded/re-serialized URL. Dropping
/// a fragment must never change a query signature, escaped separator, or Unicode path.
struct DestinationSuffix {
    let base: Substring.UTF8View
    let query: Substring.UTF8View
    let fragment: Substring.UTF8View

    init?(_ raw: String) {
        guard let input = try? CreateLink(destination: raw) else { return nil }
        let bytes = input.destinationUrl[...].utf8
        let beforeFragment = bytes.prefix { $0 != 0x23 }
        let beforeQuery = beforeFragment.prefix { $0 != 0x3f }
        self.base = beforeQuery
        self.query = beforeFragment[beforeQuery.endIndex...]
        self.fragment = bytes[beforeFragment.endIndex...]
    }

    var edits: [DestinationEdit] {
        switch (query.isEmpty, fragment.isEmpty) {
        case (false, false): [.removeQuery, .removeFragment, .removeBoth]
        case (false, true): [.removeQuery]
        case (true, false): [.removeFragment]
        case (true, true): []
        }
    }

    func removing(_ edit: DestinationEdit) -> String {
        var result = String(decoding: base, as: UTF8.self)
        if edit == .removeFragment { result += String(decoding: query, as: UTF8.self) }
        if edit == .removeQuery { result += String(decoding: fragment, as: UTF8.self) }
        return result
    }
}

public extension CreateLink {
    /// A Shortcut may request the same edit on a URL where one or both parts are already absent.
    /// Validate first, change only the requested parts, and preserve the rest of the confirmed input.
    func editingDestination(_ edit: DestinationEdit?) throws(CreationInputIssue) -> CreateLink {
        guard let edit else { return self }
        guard let original = DestinationSuffix(destinationUrl) else { throw .destination }
        return try CreationInputIssue.validated(destination: original.removing(edit),
                                                slug: slug ?? "", title: title ?? "")
    }
}
