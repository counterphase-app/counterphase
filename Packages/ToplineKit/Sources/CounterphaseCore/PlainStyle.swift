/// Counterphase's house style for anything a model writes: plain, short and human, never "AI" prose. Every prompt that
/// produces text the reader sees (summaries, reply drafts, research) carries these rules (Marc, 2 December 2026).
public enum PlainStyle {
    public static let rules = """
        Write like a busy, friendly person, not like an assistant: plain everyday words, short sentences, nothing the \
        reader would have to skim. Say it once. No filler, hedging, flattery or sign-posting ("I hope this finds you \
        well", "please do not hesitate to", "it is worth noting", "in today's fast-paced world", "delve", "seamless", \
        "robust", "leverage"). No exclamation marks unless the source uses them. Fewer words is better: when in doubt, \
        leave it out.
        """
}
