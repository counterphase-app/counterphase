// Synthetic items only. Invented sources, people and events. exp: earned | low | border; why: the reason when earned.
export const READER = {
  interests: ['Apple', 'Formula 1', 'Running', 'Local AI', 'Home espresso', 'Brighton'],
  less: ['Celebrity gossip'],
};

const f = (exp, why, source, title, text, extra = {}) => ({ exp, why, kind: extra.kind || 'reading', source, title, text, ...extra });
const social = { kind: 'social' };

export const FEED = [
  // Earned: specific, new substance for an interest.
  f('earned', 'interest', 'Orchard Report', 'Apple said to be testing a foldable iPhone for autumn 2027', 'Suppliers in two countries say Apple has ordered test panels for a book-style foldable iPhone with a 7.8-inch inner screen. People familiar with the plans say mass production could start in the summer of 2027, with a price above the current Pro Max.'),
  f('earned', 'interest', 'Fruit Developer', 'iOS 21 beta adds on-device call summaries and a new Files layout', 'The first developer beta of iOS 21 adds call summaries that run on the phone, a redesigned Files app with tabs, and battery health limits for older models. The public beta is due in July.'),
  f('earned', 'interest', 'Pit Lane Daily', 'FIA confirms 2027 engine rule change: fuel flow cut by 10 per cent', 'The FIA World Motor Sport Council approved a 10 per cent cut in fuel flow for 2027 and a new cap on energy recovery. Teams have until March to submit homologation papers.'),
  f('earned', 'interest', 'Pit Lane Daily', 'Silverstone race result: rookie takes first win after late safety car', 'A rookie driver won the British Grand Prix after a safety car on lap 48 reshuffled the order. The championship leader finished fourth and the gap is now six points.'),
  f('earned', 'interest', 'Runner Lab', 'Study: three short tempo runs beat one long run for 10k times', 'A 14-week trial with 220 recreational runners found that three 20-minute tempo sessions a week improved 10k times by 4 per cent, against 1.5 per cent for a single long run.'),
  f('earned', 'interest', 'Model Weights', 'New 8B open model runs at 40 tokens a second on a base laptop', 'A new open-weights model with 8 billion parameters reaches 40 tokens a second on a base laptop with 16 GB of memory, using a new 3-bit quantisation. Benchmarks show it close to last year\'s 30B models.'),
  f('earned', 'interest', 'Model Weights', 'llama-style runtime adds speculative decoding for phones', 'The open runtime\'s new release adds speculative decoding on phones, roughly doubling generation speed on recent handsets in the maintainers\' tests.'),
  f('earned', 'interest', 'Crema Notes', 'Grinder maker announces flat-burr model with stepless dial under £300', 'The company announced a 64 mm flat-burr grinder with a stepless dial and single-dose hopper for £279, shipping in March. Early testers report low retention.'),
  f('earned', 'interest', 'The Argus Online', 'Brighton seafront road to close for six weeks from Monday', 'Madeira Drive will close to traffic for six weeks from Monday for sea wall repairs. Buses 12 and 13 will be diverted along the A259.'),
  f('earned', 'interest', 'The Argus Online', 'Brighton council approves new cycle lane on Old Shoreham Road', 'Councillors voted to build a protected cycle lane along Old Shoreham Road. Work starts in April and is expected to take five months.'),
  f('earned', 'interest', 'Orchard Report', 'Apple announces M6 chip event for 4 November', 'Apple has sent invitations for an event on 4 November, where it is expected to introduce M6 Macs. The invitation hints at new MacBook Pro models.'),
  f('earned', 'interest', 'Runner Lab', 'Brighton Marathon changes route to finish on Madeira Drive', 'Organisers confirmed the new route for next year\'s Brighton Marathon, which will finish on Madeira Drive and avoid the Shoreham loop.'),
  // Earned: needs an action.
  f('earned', 'action', 'Orchard Report', 'Update your iPhone now: Apple fixes flaw being used in attacks', 'Apple released iOS 20.4.1 to fix a WebKit flaw that it says may have been actively exploited. Users should install the update as soon as possible.'),
  f('earned', 'action', 'Pit Lane Daily', 'British Grand Prix ticket ballot opens today and closes Sunday', 'The ballot for general admission tickets opens today at 10:00 and closes on Sunday at midnight. Fans must register to take part.'),
  f('earned', 'action', 'Runner Lab', 'Brighton 10k entries close tomorrow at noon', 'Entries for the Brighton 10k close tomorrow at noon. Places left: 140.'),
  f('earned', 'action', 'Crema Notes', 'Recall: stop using these espresso machines, kettle can overheat', 'The maker has recalled its Model E2 espresso machines sold since March because the boiler can overheat. Owners should unplug the machine and register for a free repair.'),
  // Earned: family or friend.
  f('earned', 'friend', 'Bluesky', 'We got engaged!', 'After nine years, I asked and she said yes. Party in the spring, details soon.', { ...social, fromFriend: true }),
  f('earned', 'friend', 'Mastodon', 'First day at the new job', 'Started at the lab today. Nervous but excited. Thanks for all the encouragement, everyone.', { ...social, fromFriend: true }),
  f('earned', 'friend', 'Bluesky', 'Anyone up for a run on Sunday?', 'Planning 12 km along the seafront on Sunday at 8. Coffee after. Who is in?', { ...social, personSignal: { family: true } }),
  f('earned', 'friend', 'Bluesky', 'Interesting read on rail fares', 'Sharing this: the regulator wants to change how off-peak fares work from next year.', { ...social, fromFriend: true }),
  f('earned', 'friend', 'Mastodon', 'Photos from the allotment', 'The first tomatoes of the year, and a very proud dog.', { ...social, personSignal: { family: true } }),
  f('earned', 'friend', 'X', 'Grandad turns 90 today', 'Ninety years young. Lunch at the pub with the whole family.', { ...social, personSignal: { family: true, engagement: 'high' } }),
  // Earned: favourite on social.
  f('earned', 'favourite', 'Mastodon', 'Thread: what I learned building a home lab for local models', 'Six months of running models at home: power use, noise, what worked and what I would not buy again. A thread.', { ...social, personSignal: { important: true } }),
  f('earned', 'favourite', 'Bluesky', 'New essay on slow running', 'I wrote about why I stopped racing and started running slower. Link in profile.', { ...social, personSignal: { favourite: true } }),
  f('earned', 'favourite', 'X', 'My notes from the Monza test day', 'Long day at Monza. A few observations on tyre wear and the new floor rules.', { ...social, personSignal: { important: true, engagement: 'medium' } }),
  f('earned', 'favourite', 'Bluesky', 'Dialling in a light roast', 'Today\'s attempt at a very light Kenyan: 1:2.5 ratio, 30 seconds, much better than yesterday.', { ...social, personSignal: { favourite: true } }),
  f('earned', 'favourite', 'Mastodon', 'Small update on my podcast', 'Episode 40 is out: a conversation with a bike mechanic about winter maintenance.', { ...social, personSignal: { favourite: true, follows: true } }),
  // Not earned: broad topic matches.
  f('low', '', 'Market Wire', 'Apple shares edge up 0.8% in early trading', 'Apple shares rose 0.8 per cent in early trading on Tuesday, in line with the wider technology index.'),
  f('low', '', 'Deal Hunter', 'Save 20% on Apple Watch bands this weekend', 'The retailer has cut prices on a range of third-party Apple Watch bands by 20 per cent until Sunday.'),
  f('low', '', 'Gadget Weekly', 'The 12 best iPhone cases of the year', 'From slim to rugged, these are our favourite iPhone cases this year, tested for drops and grip.'),
  f('low', '', 'Opinion Desk', 'Has Apple lost its way? We ask again', 'Critics have long argued that Apple has lost the spark of its early years. Here we revisit the familiar arguments.'),
  f('low', '', 'Gadget Weekly', 'How to clean your AirPods properly', 'Earwax and dust build up quickly. Here is how to clean your AirPods without damaging them.'),
  f('low', '', 'Paddock Style', 'What the drivers wore to the Monaco gala', 'Drivers swapped overalls for tuxedos at the annual gala. Here are the best looks.'),
  f('low', '', 'Pit Lane Daily', 'Ten greatest overtakes of all time, ranked', 'From the 1979 French Grand Prix to the modern era, we rank the best overtakes in history.'),
  f('low', '', 'Runner Lab', 'Five running shoes on sale now', 'Big discounts on last season\'s running shoes at several shops this week.'),
  f('low', '', 'Tech Listicle', '7 ways AI will change your life', 'Artificial intelligence is everywhere. Here are seven ways it may change daily life in the years ahead.'),
  f('low', '', 'Crema Notes', 'Our favourite mugs for espresso', 'A round-up of espresso cups that keep the crema intact, from porcelain to glass.'),
  f('low', '', 'Orchard Report', 'Apple Store in Leeds reopens after refit', 'The Apple Store in Leeds reopened on Saturday after a four-week refit with a new forum area.'),
  f('low', '', 'Market Wire', 'Apple supplier reports steady quarter', 'One of Apple\'s smaller component suppliers reported revenue in line with expectations for the quarter.'),
  f('low', '', 'Fruit Developer', 'Rumour roundup: everything we heard this week', 'A recap of this week\'s rumours, most of which we covered already: the foldable, the M6 event and the iOS 21 beta.', { known: 'Apple said to be testing a foldable iPhone for autumn 2027' }),
  f('low', '', 'Screen Guide', 'Apple TV+ renews office comedy for a fourth season', 'The streaming service has renewed its office comedy for a fourth season, due next year.'),
  f('low', '', 'Model Weights', 'Sponsored: try our AI writing assistant free for 30 days', 'Write emails faster with our AI assistant. Start your free trial today.'),
  // Not earned: promotions, routine, unrelated.
  f('low', '', 'Celeb Buzz', 'Pop star spotted at beach café', 'The singer was seen enjoying an ice cream at a seaside café over the weekend.'),
  f('low', '', 'World Briefs', 'Wheat prices steady in Chicago', 'Wheat futures were little changed on Tuesday as traders awaited the weekly crop report.'),
  f('low', '', 'Home & Garden', '10 houseplants that are hard to kill', 'Low light? Forgetful? These houseplants will survive almost anything.'),
  f('low', '', 'World Briefs', 'Regional elections in a distant country: turnout lower than expected', 'Turnout in regional elections was 48 per cent, below the forecast of 55 per cent.'),
  f('low', '', 'Deal Hunter', 'Flash sale: 50% off kitchen gadgets', 'Today only, half price on blenders, toasters and kettles.'),
  f('low', '', 'Recipe Box', 'Weeknight pasta in 20 minutes', 'A quick tomato and garlic pasta that uses store-cupboard ingredients.'),
  f('low', '', 'Bluesky', 'Thought of the day', 'Mondays are just Sundays that went wrong.', { ...social, personSignal: { follows: true } }),
  f('low', '', 'X', 'Hot take on productivity apps', 'Every productivity app eventually becomes a to-do list with a subscription.', { ...social, personSignal: { engagement: 'low' } }),
  f('low', '', 'Celeb Buzz', 'Reality star launches skincare line', 'The reality television star has launched her own skincare range online.'),
  f('low', '', 'Travel Now', 'The 20 most beautiful villages in Europe', 'From Alpine hamlets to coastal towns, these villages are worth the detour.'),
  // Borderline.
  f('border', '', 'Orchard Report', 'Apple\'s head of chip design to retire next year', 'The executive who led Apple\'s chip team for a decade will retire next year. A successor has been named from within the team.'),
  f('border', '', 'Pit Lane Daily', 'Explainer: how the 2027 floors will work', 'We explain the new floor rules agreed last month and what they mean for car design.'),
  f('border', '', 'Model Weights', 'Benchmark round-up: small models compared', 'We compared five small open models on reasoning and coding tasks. Results mostly confirm earlier tests.'),
  f('border', '', 'The Argus Online', 'Brighton weather: warm weekend ahead', 'Temperatures will reach 24C on Saturday with a chance of showers on Sunday evening.'),
  f('border', '', 'Runner Lab', 'Interview: an ultrarunner on training through winter', 'A long interview with an ultrarunner about running through the dark months.'),
  f('border', '', 'Mastodon', 'Notes on the new espresso standard', 'Reading the draft brewing standard. A few changes on temperature tolerance.', { ...social, personSignal: { follows: true, engagement: 'high' } }),
  f('border', '', 'Crema Notes', 'Coffee prices to rise again, roasters warn', 'Several roasters warned that bean prices will rise by around 10 per cent this winter after a poor harvest.'),
  f('border', '', 'Fruit Developer', 'Developer survey: most apps now support the new widget format', 'A survey of 400 developers found that 70 per cent have adopted the widget format introduced last year.'),
];

const m = (exp, why, from, subject, text, extra = {}) => ({ exp, why, from, title: subject, text, at: Date.UTC(2026, 11, 19, 9, 0) - (extra.hoursAgo || 2) * 3600_000, ...extra });

export const MAIL = [
  // Earned: needs an action.
  m('earned', 'action', 'Priya Natarajan', 'Can you review the contract by Thursday?', 'Hi, could you look over the attached supplier contract and tell me by Thursday whether we sign? Legal needs our answer by Friday.', { relationship: { replyFrequency: 'often' } }),
  m('earned', 'action', 'Oakfield Primary School', 'Trip form due tomorrow', 'Please return the signed consent form for the museum trip by 9am tomorrow. Children without a form cannot travel.'),
  m('earned', 'action', 'Harbour Dental', 'Please confirm your appointment', 'Your check-up is booked for Monday at 10:30. Please reply YES to confirm or call us to rearrange.'),
  m('earned', 'action', 'Tom Ellery', 'Dinner Saturday — are you in?', 'We are booking a table for eight on Saturday. Can you let me know by tonight if you are coming?', { relationship: { important: true } }),
  m('earned', 'action', 'Lettings Desk', 'Rent increase: please respond within 14 days', 'Your landlord proposes a new rent from March. Please tell us within 14 days whether you accept or wish to discuss.'),
  m('earned', 'action', 'City Council', 'Your parking permit expires in 5 days', 'Your resident parking permit expires on 24 December. Renew online before then to avoid a fine.'),
  m('earned', 'action', 'Jonas Weber', 'Quick decision on the venue', 'Two venues left for the workshop: the library (cheaper) or the hub (bigger). Which one? I need to book today.', { relationship: { replyFrequency: 'sometimes' } }),
  m('earned', 'action', 'Clinic Bookings', 'Blood test results: please book a follow-up', 'Your doctor would like to discuss your recent results. Please book a follow-up appointment this week.'),
  m('earned', 'action', 'Accounts, Studio Nine', 'Invoice 2231 overdue', 'Our invoice for the October work is now 10 days overdue. Please arrange payment or let us know if there is a problem.'),
  m('earned', 'action', 'Maya Okafor', 'Reference letter?', 'I am applying for a new role and wondered if you could be a referee. They would contact you next week. Would that be OK?', { relationship: { replyFrequency: 'rare' } }),
  // Earned: family or friend.
  m('earned', 'friend', 'Mum', 'Photos from the weekend', 'Here are the pictures from Sunday lunch. Your nephew loved the cake!', { relationship: { family: true } }),
  m('earned', 'friend', 'Sam Reyes', 'Guess who is moving to Brighton', 'Big news: we found a flat near the station and move in February. Can not wait to be neighbours.', { relationship: { important: true } }),
  m('earned', 'friend', 'Dad', 'Car is fixed', 'Just to let you know the garage fixed the car, it was only the battery. Love, Dad.', { relationship: { family: true } }),
  m('earned', 'friend', 'Lena Park', 'Thinking of you', 'Heard your news from Tom. Sending love. Coffee when you are back?', { relationship: { important: true, replyFrequency: 'often' } }),
  m('earned', 'friend', 'Aunt Ruth', 'Christmas plans', 'We will be at ours from the 23rd. Everyone welcome, no need to bring anything.', { relationship: { family: true } }),
  m('earned', 'friend', 'Chris Dale', 'Race report from Valencia', 'Finished in 3:12! Legs are destroyed. Full story over a beer soon.', { relationship: { important: true } }),
  // Earned: interest / worth reading.
  m('earned', 'interest', 'Local Models Weekly', 'Issue 88: running 8B models at 40 tokens a second', 'This week: a new 3-bit quantisation that lets an 8B model run at 40 tokens a second on a base laptop, with our own measurements and setup notes.', { isBulk: true, readRatio: { read: 18, finished: 15, avgRatio: 0.82, level: 'high' } }),
  m('earned', 'interest', 'Paddock Letter', 'The 2027 engine rules, explained in depth', 'A long read on the fuel-flow cut agreed this week, what each manufacturer has said, and who stands to gain.', { isBulk: true, readRatio: { read: 22, finished: 19, avgRatio: 0.88, level: 'high' } }),
  m('earned', 'interest', 'The Long Run', 'Essay: what a 14-week trial says about tempo runs', 'An essay on the new tempo-run study, with the data, its limits and how to use it in a training plan.', { isBulk: true, readRatio: { read: 12, finished: 10, avgRatio: 0.8, level: 'high' } }),
  m('earned', 'interest', 'Orchard Insider', 'iOS 21 beta: every new feature, tested', 'We spent the weekend with the iOS 21 beta. Here is what the call summaries, the new Files app and the battery limits are actually like.', { isBulk: true, readRatio: { read: 9, finished: 7, avgRatio: 0.75, level: 'high' } }),
  // Not earned.
  m('low', '', 'ShoeMart', '48 hours only: 40% off everything', 'Our biggest sale of the year ends Sunday. Use code SAVE40 at checkout.', { isBulk: true }),
  m('low', '', 'Parcel Express', 'Your parcel is on its way', 'Your order will arrive tomorrow between 9:00 and 13:00. No action needed.', { isBulk: true }),
  m('low', '', 'Online Store', 'Order confirmation #55120', 'Thank you for your order. We will email you when it ships.', { isBulk: true }),
  m('low', '', 'Cloud Account', 'New sign-in from Chrome on Mac', 'We noticed a new sign-in to your account. If this was you, you can ignore this message.', { isBulk: true }),
  m('low', '', 'Social Network', 'You have 12 new notifications', 'See what your connections have been up to this week.', { isBulk: true }),
  m('low', '', 'Energy Co', 'Your monthly statement is ready', 'Your December statement is ready to view. Your direct debit of £84 will be collected on the 1st.', { isBulk: true }),
  m('low', '', 'Webinar Hub', 'Last chance: join our webinar on growth', 'Reserve your seat for tomorrow\'s webinar on scaling your business.', { isBulk: true }),
  m('low', '', 'Tech Digest', 'This week in tech: 25 links', 'Our usual round-up of 25 links from around the web.', { isBulk: true, readRatio: { read: 10, finished: 1, avgRatio: 0.15, level: 'low' } }),
  m('low', '', 'Security Team', 'URGENT: verify your password now', 'Your mailbox will be closed today unless you confirm your password at the link below.'),
  m('low', '', 'Bank Alerts', 'Payment received', 'You received a payment of £25.00 into your current account.', { isBulk: true }),
  m('low', '', 'Streaming Service', 'New this month', 'Here is what is coming to the service in January.', { isBulk: true }),
  m('low', '', 'Airline', 'Earn double points this winter', 'Book by 31 January and earn double points on all flights.', { isBulk: true }),
  m('low', '', 'Fitness App', 'Your weekly summary', 'You ran 3 times this week for a total of 21 km.', { isBulk: true }),
  m('low', '', 'Apple Deals Daily', 'Today\'s best Apple accessory deals', 'Cases, chargers and bands, all discounted today.', { isBulk: true, readRatio: { read: 6, finished: 0, avgRatio: 0.1, level: 'low' } }),
  m('low', '', 'Calendar', 'Reminder: Team sync tomorrow', 'Automatic reminder: Team sync, tomorrow 10:00–10:30.', { isBulk: true }),
  m('low', '', 'Hotel Group', 'How was your stay? Tell us in 2 minutes', 'Please rate your recent stay. Your feedback helps us improve.', { isBulk: true }),
  // Borderline.
  m('border', '', 'Generalist Letter', 'Sunday reading: ten essays we liked', 'A mixed selection of essays from the week, from economics to gardening.', { isBulk: true, readRatio: { read: 8, finished: 4, avgRatio: 0.5, level: 'medium' } }),
  m('border', '', 'Ana Silva', 'FYI: slides from today', 'Attached are the slides from today\'s meeting, for reference. Nothing needed from you.', { relationship: { replyFrequency: 'sometimes' } }),
  m('border', '', 'Broadband Co', 'Changes to your terms', 'We are updating our terms of service from February. You do not need to do anything.', { isBulk: true }),
  m('border', '', 'Running Club', 'December newsletter', 'Club news: the Christmas run, new kit and a reminder about subs.', { isBulk: true, readRatio: { read: 5, finished: 3, avgRatio: 0.6, level: 'medium' } }),
];
