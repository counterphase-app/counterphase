import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct PipelineGoldenTests {
    struct File: Decodable {
        struct Row: Decodable {
            let id: Int64
            let signals: Signals
            let x: FeatureVector
            let ctx: FeatureContext
            let p: Double
            let bucket: Bucket
            let why: [String]
            let label: [Double]
        }
        struct Taught: Decodable { let id: Int64; let p: Double; let bucket: Bucket; let why: [String] }
        struct Teaching: Decodable {
            let feedback: [TeachingEvent]
            let over: [String: Override]
            let nudge: [String: Double]
            let decisions: [Taught]
            let senders: [String]
            let rescored: [Taught]
        }
        let now: Int
        let msgs: [PipelineMessage]
        let me: [String]
        let inbound: [Int64]
        let sent: [Int64]
        let rows: [Row]
        let weights: Weights
        let info: FitInfo
        let backtest: BacktestResult
        let teaching: Teaching
    }

    static let file = Result { try Golden.load("pipeline", as: File.self) }

    @Test func signalsFeaturesAndReasons() throws {
        let f = try Self.file.get()
        let me = Pipeline.myAddresses(f.msgs)
        #expect(me == Set(f.me))
        let (inbound, sent) = Pipeline.signals(f.msgs, me: me)
        #expect(inbound.map(\.id) == f.inbound)
        #expect(sent.map(\.id) == f.sent)
        let hist = Pipeline.History(inbound: inbound, sent: sent, me: me)
        let weights = try Self.file.get().weights
        #expect(inbound.count == f.rows.count)
        for (m, r) in zip(inbound, f.rows) {
            #expect(m.signals == r.signals, "signals of \(m.mid)")
            let (x, ctx) = Pipeline.features(m, hist, rules: .prototype)
            #expect(x == r.x, "features of \(m.mid)")
            #expect(ctx == r.ctx, "context of \(m.mid)")
            let (y, sw) = Pipeline.label(m)
            #expect([Double(y), sw] == r.label)
            let d = Pipeline.decide(weights, m, x, ctx)
            #expect(close(d.p, r.p), "score of \(m.mid): \(d.p) vs \(r.p)")
            #expect(d.bucket == r.bucket, "bucket of \(m.mid)")
            #expect(d.why == r.why, "reasons of \(m.mid)")
        }
    }

    @Test func fitAndBacktestMatchPython() throws {
        let f = try Self.file.get()
        let run = Pipeline.run(f.msgs, now: f.now, rules: .prototype)
        #expect(run.info == f.info)
        #expect(run.weights.count == f.weights.count)
        for (k, v) in f.weights { #expect(abs(run.weights[k]! - v) <= 1e-9, "weight \(k): \(run.weights[k]!) vs \(v)") }
        #expect(f.weights.allSatisfy { run.weights[$0.key]! == $0.value }, "bit-exact")
        #expect(run.backtest == f.backtest)
        #expect(f.info.fitted && f.backtest.fitted)
    }

    @Test func teachingOverridesNudgesAndRescore() throws {
        let f = try Self.file.get()
        let (over, nudge) = Pipeline.teaching(f.teaching.feedback)
        #expect(Dictionary(uniqueKeysWithValues: over.map { (String($0.key), $0.value) }) == f.teaching.over)
        #expect(nudge == f.teaching.nudge)
        let run = Pipeline.run(f.msgs, teaching: f.teaching.feedback, now: f.now, rules: .prototype)
        for t in f.teaching.decisions {
            let d = run.decisions[t.id]!
            #expect(close(d.p, t.p) && d.bucket == t.bucket && d.why == t.why, "taught decision \(t.id)")
        }
        let rows = Dictionary(uniqueKeysWithValues: f.rows.map { ($0.id, $0) })
        for r in f.teaching.rescored {
            let row = rows[r.id]!
            let d: Decision
            if f.teaching.senders.contains(row.signals.skey) {
                d = Pipeline.rescore(f.weights, x: row.x, nudge: nudge[row.signals.skey] ?? 0, override: over[r.id], oldReasons: row.why)
            } else {
                d = Decision(p: row.p, bucket: row.bucket, why: row.why)
            }
            #expect(close(d.p, r.p) && d.bucket == r.bucket && d.why == r.why, "rescored \(r.id)")
        }
    }
}

@Suite struct ImportanceModelGoldenTests {
    struct File: Decodable {
        struct Fit: Decodable {
            struct Row: Decodable {
                let x: FeatureVector; let y: Int; let sw: Double
                init(from d: Decoder) throws {
                    var c = try d.unkeyedContainer()
                    x = try c.decode(FeatureVector.self); y = try c.decode(Int.self); sw = try c.decode(Double.self)
                }
            }
            struct KW: Decodable { let lam: Double?; let iters: Int? }
            let name: String
            let rows: [Row]
            let kw: KW
            let weights: Weights
            let info: FitInfo
        }
        struct B: Decodable { let p: Double; let bucket: Bucket }
        struct S: Decodable { let z: Double; let p: Double }
        struct C: Decodable { let x: FeatureVector; let c: FeatureVector; let p: Double }
        let priors: FeatureVector
        let fits: [Fit]
        let buckets: [B]
        let sigmoid: [S]
        let contributions: [C]
    }

    @Test func fittedWeightsWithin1e9() throws {
        let f = try Golden.load("model", as: File.self)
        #expect(f.priors.map(\.key) == ImportanceModel.priors.map(\.0))
        #expect(f.priors.map(\.value) == ImportanceModel.priors.map(\.1))
        for fit in f.fits {
            let (w, info) = ImportanceModel.fit(fit.rows.map { TrainingRow($0.x, $0.y, $0.sw) }, lam: fit.kw.lam ?? 0.03, iters: fit.kw.iters ?? 300)
            #expect(info == fit.info, "\(fit.name)")
            for (k, v) in fit.weights { #expect(abs(w[k]! - v) <= 1e-9, "\(fit.name) \(k): \(w[k]!) vs \(v)") }
            #expect(fit.weights.allSatisfy { w[$0.key]! == $0.value }, "\(fit.name) bit-exact")
        }
    }

    @Test func bucketsSigmoidAndContributions() throws {
        let f = try Golden.load("model", as: File.self)
        for b in f.buckets { #expect(ImportanceModel.bucket(b.p) == b.bucket, "\(b.p)") }
        for s in f.sigmoid { #expect(close(ImportanceModel.sigmoid(s.z), s.p), "\(s.z)") }
        for c in f.contributions {
            let got = ImportanceModel.contributions(ImportanceModel.priorWeights, c.x)
            #expect(got.map(\.key) == c.c.map(\.key))
            #expect(zip(got, c.c).allSatisfy { close($0.value, $1.value) })
            #expect(close(ImportanceModel.predict(ImportanceModel.priorWeights, c.x), c.p))
        }
    }
}
