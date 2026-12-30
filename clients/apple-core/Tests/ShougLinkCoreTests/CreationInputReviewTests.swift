import Foundation
import Testing
@testable import ShougLinkCore

@Suite("Creation input review")
struct CreationInputReviewTests {
    @Test func choosePartsWithoutReserializingTheKeptBytes() throws {
        let address = "https://SOURCE.test:443/%e3%81%82%3F/日?route=%2fA+%23&x=&x=1#部屋?floor=1"
        let base = "https://SOURCE.test:443/%e3%81%82%3F/日"
        let query = "?route=%2fA+%23&x=&x=1"
        let fragment = "#部屋?floor=1"
        let input = try CreateLink(destination: address, slug: "ABC_1", title: "日程")
        #expect(try input.editingDestination(nil) == input)
        for (edit, expected) in [(DestinationEdit.removeQuery, base + fragment),
                                 (.removeFragment, base + query), (.removeBoth, base)] {
            let prepared = try input.editingDestination(edit)
            #expect(prepared.destinationUrl.utf8.elementsEqual(expected.utf8))
            #expect(prepared.title == "日程")
            #expect(prepared.slug == "abc_1")
        }
    }

    @Test func handlesEmptyPartsEscapesAndQuestionMarksInsideFragments() throws {
        for (value, expected) in [
            ("https://source.test", [DestinationEdit]()),
            ("https://source.test/one%3Ftwo%23three", []),
            ("https://source.test/#p?q", [.removeFragment]),
            ("https://source.test/?", [.removeQuery]),
            ("https://source.test/#", [.removeFragment]),
            ("https://source.test/?#", [.removeQuery, .removeFragment, .removeBoth])
        ] {
            let parts = try #require(DestinationSuffix(value))
            #expect(parts.edits == expected)
        }
        // A missing selected part in Shortcuts is a no-op, not an error or a reason to drop other parts.
        let fragmentOnly = try CreateLink(destination: "https://source.test/#p?q")
        #expect(try fragmentOnly.editingDestination(.removeQuery) == fragmentOnly)
        #expect(try fragmentOnly.editingDestination(.removeBoth).destinationUrl == "https://source.test/")
        #expect(DestinationSuffix("not-a-web-link?q") == nil)
    }

    @MainActor @Test func editingIsOptInAndUndoRestoresOnlyTheURL() throws {
        let form = CreationForm()
        let original = " https://source.test/page?ref=x#a\u{301} "
        form.destination = original
        form.slug = "Guide"
        #expect(form.destinationEdits == [.removeQuery, .removeFragment, .removeBoth])
        #expect(!form.canUndoDestinationEdit)
        #expect(form.input?.destinationUrl == original.trimmingCharacters(in: .whitespaces))
        form.editDestination(.removeFragment)
        #expect(form.destination == "https://source.test/page?ref=x")
        form.editDestination(.removeQuery)
        form.title = "朝の予定"
        #expect(form.input?.destinationUrl == "https://source.test/page")
        #expect(form.canUndoDestinationEdit)
        #expect(!form.canRestoreSharedDestination(original))
        #expect(form.canRestoreSharedDestination("https://different.test/"))
        form.undoDestinationEdit()
        #expect(form.destination.utf8.elementsEqual(original.utf8))
        #expect(form.title == "朝の予定" && form.slug == "Guide")
        #expect(!form.canUndoDestinationEdit)
        #expect(form.result == nil && form.unconfirmedCount == 0)
    }

    @MainActor @Test func manualEditingDoesNotUndoOverNewInput() {
        let form = CreationForm()
        form.destination = "https://source.test/?q=one"
        form.editDestination(.removeQuery)
        form.destination = "https://different.test/"
        form.undoDestinationEdit()
        #expect(form.destination == "https://different.test/")
        #expect(form.canRestoreSharedDestination("https://source.test/?q=one"))
        #expect(!form.canRestoreSharedDestination("https://different.test/"))
        #expect(!form.canUndoDestinationEdit)
        form.destination = "not a URL"
        form.editDestination(.removeBoth)
        #expect(form.destination == "not a URL")
        #expect(form.inputIssue == .destination)
    }

    @Test func instructionsComeFromTheSameContractAndDoNotEchoAnyInput() throws {
        let url = "https://source.test/?synthetic=example"
        let long = String(repeating: "😀", count: 256)
        let cases: [(String, String, String, CreationInputIssue?)] = [
            (" ", "", "", .destinationMissing), ("bad", "*", "ok", .destination),
            (url, "x", "途中\n改行", .name), (url, "ok", long + "x", .name),
            (url, "_abc", "正常", .slug), (url, String(repeating: "a", count: 65), "", .slug),
            (url, String(repeating: "A", count: 64), long, nil), (url, " ABC ", " 名 ", nil)
        ]
        for (destination, slug, title, expected) in cases {
            let contract = try? CreateLink(destination: destination, slug: slug, title: title)
            do {
                let checked = try CreationInputIssue.validated(destination: destination, slug: slug, title: title)
                #expect(expected == nil)
                #expect(checked == contract)
            } catch {
                #expect(contract == nil)
                #expect(error == expected)
                #expect(!error.localizedDescription.contains("synthetic"))
            }
        }
    }
}
