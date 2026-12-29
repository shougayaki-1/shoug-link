import ShougLinkCore
import SwiftUI

struct PublicationLabel: View {
    let period: PublicationPeriod
    @Environment(\.scenePhase) private var phase
    @State private var observed = Date.now

    var body: some View {
        label(period.notice(at: observed))
            .font(.subheadline)
            .fixedSize(horizontal: false, vertical: true)
            .task(id: phase == .active ? period : nil) {
                guard phase == .active, case let .window(start, end) = period else { return }
                observed = .now
                for date in [start, end].compactMap({ $0 }) {
                    // Recheck the wall clock after waking. Bound long waits for distant dates.
                    while observed < date {
                        do { try await Task.sleep(for: .seconds(min(86_400, date.timeIntervalSince(observed)))) }
                        catch { return }
                        observed = .now
                    }
                }
            }
    }

    @ViewBuilder private func label(_ notice: PublicationPeriod.Notice?) -> some View {
        switch notice {
        case .unknown:
            Label("公開期間を確認できません", systemImage: "questionmark.circle")
        case .upcoming(let date):
            Label("公開開始前　\(time(date)) 開始", systemImage: "clock")
        case .expired(let date):
            Label("期限切れ　\(time(date)) 終了", systemImage: "exclamationmark.triangle")
        case .ends(let date):
            Label("公開終了予定　\(time(date))", systemImage: "calendar")
        case nil:
            EmptyView()
        }
    }

    private func time(_ date: Date) -> String {
        date.formatted(date: .numeric, time: .standard)
    }
}
