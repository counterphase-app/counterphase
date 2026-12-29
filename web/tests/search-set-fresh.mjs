/**
 * Twelve questions that nothing was tuned on: they were written after the prompts and the search were finished, and asked
 * once. The right answers are put between the things of search-set.mjs.
 */
import { THINGS as OTHERS } from './search-set.mjs';

const ROWS = [
  ['reading', 31, 'Kelp forests return after the otters came back', 'Lena Voss', 'Tide Pool', 'opened', 'Otters eat the urchins that had stripped the seabed bare.', 'cute animals that saved plants under the sea'],
  ['reading', 52, 'The pencil that wrote a kilometre a day', 'Priya Nand', 'Desk Work', 'saved', 'A factory in Keswick tests graphite on a paper drum.', 'how they check how long something to write with lasts'],
  ['reading', 18, 'Why lifts have mirrors', 'Ines Calder', 'Structures Weekly', 'opened', 'Waiting feels shorter when there is something to look at.', 'trick that makes people complain less in an elevator'],
  ['reading', 61, 'A referee hears four thousand insults a year', 'Jon Piers', 'Market Wire', 'opened', 'Amateur football clubs lose officials faster than they can train them.', 'sport people being rude to the one with the whistle'],
  ['video', 21, 'Tuning a piano by ear', 'Porch Guitar', 'Porch Guitar', 'played', 'Listen for the beats between two strings until they slow down.', 'getting an instrument with keys to sound right again'],
  ['video', 34, 'Inside the parcel sorting hall at 3 am', 'Sky Desk', 'Sky Desk', 'unfinished', 'Forty thousand boxes an hour on eleven kilometres of belt.', 'where my packages go during the night'],
  ['podcast', 16, 'The great toilet paper panic', 'Tall Tales', 'Tall Tales', 'played', 'In 1973 a television joke emptied the shelves.', 'funny episode about everybody hoarding for no reason'],
  ['podcast', 47, 'Allergic to the cold', 'Dr Nuala Frey', 'Plain Medicine', 'opened', 'Some people get hives from a swim or an ice cream.', 'illness where winter gives you a rash'],
  ['mail', 9, 'Your deposit has been returned', 'Hollis Lettings', 'Home', 'opened', 'We have sent back 900 after the final inspection of the flat.', 'did I get my money back from the old landlord'],
  ['mail', 26, 'Minutes of Tuesday', 'Femke Dorn', 'Work', 'answered', 'We agreed to move the launch to March and to drop the printed guide.', 'when did we decide to postpone the release'],
  ['event', -6, 'Eye test', 'Family', 'Family', '', 'Vision House, bring your old glasses.', 'appointment for new spectacles'],
  ['note', 13, 'Boiler', '', '', '', 'Turn the blue tap a quarter until the needle is at 1.5, then close it.', 'what I wrote down about the heating losing pressure'],
];

const added = ROWS.map(([kind, days, title, author, source, did, text], index) => ({ n: 9000 + index, kind, days, title, author, source, ...(did ? { did } : {}), text }));
export const THINGS = /** @type {import('./search-set.mjs').Thing[]} */ ([...OTHERS, ...added]);
export const QUESTIONS = ROWS.map(([kind, , title, , , , , question]) => ({ kind, title, question }));
