/**
 * Vague questions with one right answer each, over invented things. Every name, source and event is made up, or is
 * common knowledge. The text is what a feed or a mail would have, and the question is what somebody remembers of it.
 *
 * kind | days ago | title | who | where from | what the person did | text | question
 */
const ROWS = `
reading | 40 | Why the Millennium footbridge had to close after two days | Ines Calder | Structures Weekly | opened | Thousands of walkers fell into step and the deck began to move sideways. Engineers added dampers before it opened again. | that article about the bridge that sways
reading | 12 | Lidar shows a lost city under the Guatemalan jungle | Tomas Reel | Field Notes | opened | Lasers from an aircraft saw through the trees. Causeways and reservoirs of the Maya lie under the canopy. | ruins found with lasers from a plane
reading | 75 | Sourdough without a scale | Mina Okafor | The Slow Oven | saved | A starter forgives more than people think. Flour, water and a warm corner are enough. | bread recipe where you don't weigh anything
reading | 20 | The last lighthouse keeper of Skerry Rock | Ada Holm | Coast Letters | opened | For thirty years he lit the lamp by hand. The light has run by itself since spring. | story about a man who lived alone on an island and looked after a lamp
reading | 8 | Regulators fine a ride app over hidden fees | Jon Piers | Market Wire | | The company showed one price and charged another at the end of the trip. | taxi company punished for secret charges
reading | 33 | How octopuses taste with their arms | Lena Voss | Tide Pool | opened | Suckers carry receptors that work on touch, so an arm knows what it holds. | sea animal that can taste by touching
reading | 55 | A four-day week, two years on | Priya Nand | Desk Work | saved | Sixty firms kept the shorter week. Output held and sick leave fell. | companies that let people work less days
reading | 5 | Concrete that heals its own cracks | Ines Calder | Structures Weekly | | Bacteria in the mix make limestone when water gets in. | building material that repairs itself
reading | 90 | What the dark does to migrating birds | Oskar Lind | Field Notes | opened | Lit towers pull flocks off course. Cities that dim their lights in autumn lose fewer. | birds getting confused by city lights
reading | 14 | The quiet return of the night train | Clara Boon | Rail and Road | saved | Sleeper cars run again between Vienna and Amsterdam, and they sell out weeks ahead. | travelling across europe while you sleep
reading | 64 | Your phone knows you are walking funny | Sam Adeyo | Signal and Noise | opened | Sensors can tell a limp months before a doctor does. | early sign of illness from how people move
reading | 28 | Old batteries find a second life in village grids | Ruta Kalnin | Power Lines | opened | Packs from electric cars store sun for the evening. They last ten more years. | reusing car batteries for houses
video | 26 | Hand-cut dovetails in ten minutes | Elm Workshop | Elm Workshop | unfinished | One saw, one chisel and no jigs. | that video about the joiner I half watched last month
video | 10 | I restored a 1960s espresso machine | Brass and Steam | Brass and Steam | played | New seals, a lot of descaling and one burnt finger. | the guy who fixes an old coffee maker
video | 45 | Why do planes still have ashtrays? | Sky Desk | Sky Desk | played | Smoking is banned, but the rules ask for a safe place to put one out. | video on something odd in airplane toilets
video | 6 | Three chords, forty songs | Porch Guitar | Porch Guitar | unfinished | G, C and D, and a capo for the rest. | easy music lesson I didn't finish
video | 70 | Building a canoe from one spruce | Northwater | Northwater | played | From the standing tree to the first paddle in a year. | someone making a boat out of a single tree
video | 17 | The mathematics of shuffling cards | Seven Riffles | Seven Riffles | opened | After seven riffles a deck is as random as it gets. | how many times you need to mix a deck
podcast | 24 | Episode 88: The man who sold the Eiffel Tower | Tall Tales | Tall Tales | played | Victor Lustig sold it for scrap, and then he sold it again. | episode about a con artist and a famous monument
podcast | 11 | Sleep, and why you cannot bank it | Dr Nuala Frey | Plain Medicine | unfinished | Lying in on Sunday does not repay the week. | podcast on resting at the weekend to catch up
podcast | 50 | What seeds remember | Root Talk | Root Talk | played | A vault in the ice at Svalbard, and the people who fill it. | the one about storing plants in the arctic
podcast | 3 | The collapse of the cod | Salt Air | Salt Air | | Newfoundland closed its fishery in 1992, and the fish did not come back. | fishermen who lost their jobs in canada
podcast | 38 | Can a city be quiet? | Street Level | Street Level | unfinished | Barcelona puts cars out of nine blocks at a time. | streets without traffic in spain
social | 4 | Our comet pictures from last night | Pia Sand | Pia Sand | opened | Two tails over the ridge, thirty seconds at f/2. | photo of the thing in the sky with a tail
social | 9 | Small update: the museum is hiring two bookbinders | Paper House | Paper House | | Part time, with training. | job post for people who repair old books
social | 15 | We are closing the shop at the end of January | Corner Records | Corner Records | opened | Thank you for twenty-two years of vinyl. | record store that is shutting down
mail | 7 | Boiler inspection on Thursday | Havel Heating | Home | answered | Our engineer comes between nine and eleven. Please keep the cupboard clear. | when is the heating man coming
mail | 21 | Invoice 2041 for the garden wall | Stone and Sons | Home | opened | The balance for the retaining wall is due in fourteen days. | bill from the builders
mail | 2 | Change to your flight BA 714 | Skylark Travel | Home | opened | Your departure moved from 10:05 to 13:40. The seats stay the same. | my plane leaves later now
mail | 30 | Your deposit | Maple Lettings | Home | answered | We return the full amount after the inventory on the 30th. | landlord giving money back
mail | 13 | Results of the swimming gala | Otter Club | Home | | Team B came second, and the relay set a club record. | how the kids did in the pool competition
mail | 48 | Notes after our call about the website | Bea Lund | Work | answered | You will send the copy by Friday, and I draft three home pages. | what did the designer and I agree
mail | 16 | Feedback on draft two | Ferdi Haas | Work | opened | Chapter four is too long, and the ending comes too soon. | comments of my editor on the manuscript
mail | 34 | Renewal of your library card | Town Library | Home | | It expires soon. Bring proof of address. | borrowing books card that runs out
event | -3 | Dentist, Dr Amari | Home | Home | | Check-up and cleaning. Mill Lane 4. | appointment for my teeth
event | -9 | Parents' evening, class 4b | Family | Family | | Ten minutes with Ms Roth in the gym. | talk with the teacher at school
event | -20 | Tyre change at Kroll | Home | Home | | Winter set is in the cellar. | when does the car go to the garage
note | 19 | Paint for the hall | | | | Warm white, code 9010, two coats. The tin is in the shed. | which colour did we use for the corridor
note | 60 | Names of the neighbours | | | | Upstairs Ivo and Marta, left side the Brandts, their dog is Pixel. | what was the dog next door called
note | 36 | Wifi at the cabin | | | | Router behind the stove. Restart it when it rains. | internet in the holiday house
reminder | -4 | Water the fig while Marta is away | | Home | | Twice a week, and only a little. | plant I have to look after
reminder | -12 | Cancel the trial of the film service | | Home | | Before it costs money. | stop the subscription before they charge me
highlight | 22 | A map is a list of what somebody decided to leave out | The politics of maps | | | Remember this for the talk. | quote about cartography and choosing
highlight | 31 | Boredom is the dream bird that hatches the egg of experience | On doing nothing | | | | passage about having nothing to do`;

/** Things like the right ones, so that a word or a subject alone does not decide. */
const NEAR = `
reading | 44 | A new bridge for cyclists opens in Utrecht | Rail and Road | It crosses the canal next to the station.
reading | 18 | Suspension bridges, explained in six drawings | Structures Weekly | Cables, towers and anchors.
reading | 52 | Who cleans the bridge? A day with the painters | City Pages | They start again when they reach the end.
reading | 23 | Roman coins found in a field near Trier | Field Notes | A farmer saw them after the rain.
reading | 61 | Rye bread for beginners | The Slow Oven | Weigh the flour to the gram.
reading | 7 | Flatbread in a pan | The Slow Oven | Ten minutes and no oven.
reading | 29 | The lamp makers of Murano | Coast Letters | Glass, fire and patience.
reading | 81 | Life on an island of forty people | Coast Letters | The ferry comes on Tuesdays.
reading | 9 | Taxi drivers ask for clearer rules at the airport | Market Wire | The queue is now an hour long.
reading | 36 | Bank pays back customers after a fee error | Market Wire | Letters go out this month.
reading | 41 | Why crabs walk sideways | Tide Pool | It is in the knees.
reading | 13 | Working from home on Fridays | Desk Work | Offices are empty at the end of the week.
reading | 66 | A brick made of mushrooms | Structures Weekly | It is light, and it burns slowly.
reading | 27 | Storks stay for the winter | Field Notes | Landfills feed them.
reading | 58 | Street lamps get a warmer colour | City Pages | Residents chose amber.
reading | 11 | Airlines add flights to the Alps | Rail and Road | Skiers book late this year.
reading | 47 | Ten walks through Vienna | City Pages | Most begin at a tram stop.
reading | 39 | The price of car batteries falls again | Power Lines | Cheaper cells from new plants.
reading | 72 | Solar roofs in the old town | Power Lines | The tiles look like slate.
video | 31 | Sharpening a chisel | Elm Workshop | Flat first, and then the edge.
video | 53 | A workbench from scrap wood | Elm Workshop | Screws and no glue.
video | 19 | The best beans for espresso | Brass and Steam | Light or dark, and why.
video | 25 | How airports lose your luggage | Sky Desk | Belts, tags and short connections.
video | 40 | Tuning a guitar by ear | Porch Guitar | The fifth fret trick.
video | 12 | Card tricks for children | Seven Riffles | Three that always work.
video | 37 | Paddling the Yukon alone | Northwater | Eleven days, two bears.
podcast | 33 | Episode 85: The woman who faked a kingdom | Tall Tales | Poyais had no port and no people.
podcast | 27 | Coffee and your heart | Plain Medicine | Three cups are fine for most.
podcast | 60 | Roots that talk | Root Talk | Fungi pass messages between trees.
podcast | 16 | Whales on the radio | Salt Air | Forty years of recordings.
podcast | 49 | The bus that nobody takes | Street Level | Line 14 at midnight.
social | 12 | New telescope day | Pia Sand | Clouds, of course.
social | 35 | The bindery has a new press | Paper House | It took six people.
social | 28 | Sunday opening hours | Corner Records | From noon.
mail | 17 | Offer for a new boiler | Havel Heating | The price holds until the end of the month.
mail | 44 | Garden tools on sale | Green Corner | Rakes, shears and gloves.
mail | 25 | Your flight was booked | Skylark Travel | Two passengers, one bag each.
mail | 56 | House rules | Maple Lettings | Bicycles belong in the yard.
mail | 37 | Training moves to Wednesday | Otter Club | The pool is closed on Tuesdays.
mail | 20 | Invoice for hosting | Cloud Nine | Paid by card.
mail | 9 | New arrivals at the library | Town Library | Thrillers, and a shelf on gardens.
event | -5 | Dinner with Ivo and Marta | Home | They bring dessert.
event | -14 | School play | Family | Doors open at six.
event | -2 | Call with Bea | Work | Home pages.`;

const SUBJECTS = 'council budget,harbour works,tram timetable,river festival,choir season,market hall,school roof,ice rink,bus lanes,water prices,film week,chess club,orchard,flood wall,city archive,youth theatre,bike parking,tennis court,town clock,weather station'.split(',');
const TURNS = ['What changes with the %', 'The % in numbers', 'Five questions about the %', 'A morning at the %', 'More money for the %', 'Delay for the %', 'Readers write about the %', 'The % then and now', 'New plans for the %', 'Who pays for the %?'];
const HOUSES = 'Harbour Herald,The Evening Post,Town Crier,North Side News,The Weekly Round,Mill Street Mail,Market Echo,The Bell,Riverside Review,The Morning Leaf'.split(',');

const cells = (text) => text.trim().split('\n').map((line) => line.split('|').map((cell) => cell.trim()));
const DID = ['opened', 'saved', 'answered', 'played', 'unfinished'];

/** @typedef {{ n: number, kind: string, days: number, title: string, author: string, source: string, did: string, text: string }} Thing */
const right = cells(ROWS).map(([kind, days, title, author, source, did, text], n) => ({ n, kind, days: Number(days), title, author, source, did: DID.includes(did) ? did : '', text }));
const near = cells(NEAR).map(([kind, days, title, source, text], n) => ({ n: 100 + n, kind, days: Number(days), title, author: source, source, did: Number(days) > 8 ? 'opened' : '', text }));
const daysOf = (s, n) => 1 + ((s * 7 + n * 11) % 80);
/** The rest of the feeds, which is about none of it. Only what the person opened is still there after ten days. */
const rest = SUBJECTS.flatMap((subject, s) => TURNS.map((turn, n) => ({
  n: 1000 + s * 100 + n, kind: 'reading', days: daysOf(s, n), title: turn.replace('%', subject), author: '', source: HOUSES[(s + n) % HOUSES.length], did: daysOf(s, n) > 8 ? 'opened' : '', text: `The town writes about the ${subject}. Nothing is decided yet, and the meeting is open to all.`,
})));

/** @type {Thing[]} */
export const THINGS = [...right, ...near, ...rest];
/** @type {{ question: string, title: string, kind: string }[]} */
export const QUESTIONS = cells(ROWS).map(([kind, , title, , , , , question]) => ({ question, title, kind }));
