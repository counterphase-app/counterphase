// counterphase-agent, bundled in Counterphase.app/Contents/Helpers. Everything is in CounterphaseAgentKit (AgentCLI).

import Foundation
import CounterphaseAgentKit

exit(AgentCLI().run(Array(CommandLine.arguments.dropFirst())))
