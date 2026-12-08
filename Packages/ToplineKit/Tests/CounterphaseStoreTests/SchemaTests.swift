import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct SchemaTests {
    @Test func schemaV1Applies() throws {
        let q = try CounterphaseSchema.open()
        let tables = try q.read { try String.fetchAll($0, sql: "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name") }
        for t in ["message", "location", "body", "classification", "decision", "summary", "feedback", "snooze", "write_log", "setting", "usage"] {
            #expect(tables.contains(t))
        }
    }
}
