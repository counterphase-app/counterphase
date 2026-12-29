/** The suggested questions under an item: what the server and the page both have to know about them. */

/**
 * Whether only the words of an episode or a video could answer this question. A guess from its wording, made to lean
 * towards keeping: who, when and where can often be read in the description.
 */
const SAID = /\b(?:say|says|said|saying|mention(?:s|ed)?|discuss(?:es|ed)?|argu(?:e|es|ed|ment|ments)|explain(?:s|ed)?|think|thinks|thought|recommend(?:s|ed|ation|ations)?|suggest(?:s|ed|ion|ions)?|advise(?:s|d)?|advice|claim(?:s|ed)?|describ(?:e|es|ed)|tells?|told|talk(?:s|ed)?|cover(?:s|ed)?|conclude(?:s|d)?|conclusions?|reveal(?:s|ed)?|propos(?:e|es|ed|al|als)|predict(?:s|ed)?|warn(?:s|ed)?|points?|takeaways?|take away|views?|opinions?|reasons?|examples?|quotes?|summari[sz]e|summary|make (?:the |a )?case|makes (?:the |a )?case)\b|\bin (?:this|the) (?:episode|video|interview|conversation)\b/i;
const QUESTION = /[?？]\s*$|^(?:what|which|why|how|who|whom|whose|when|where|is|are|was|were|does|do|did|can|could|would|will|has|have|explain|compare|summari[sz]e|tell me)\b/i;

/** A question, not something to do such as saving a date, that needs what was said. */
export const needsWhatWasSaid = (text) => QUESTION.test(text) && SAID.test(text);
