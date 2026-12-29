/**
 * Invented news for judging which items report the same event. Written before the rule that it tests.
 *
 * Each family holds events that are easy to confuse. Items of one event match. Items of two events do not, in the
 * same family or not. `TUNED` was used to set the limits of the rule. `SECOND` was unseen then: ten of eleven pairs were
 * joined and one wrongly, a semi-final with its final, which led to a stricter rule. `UNSEEN` was written after that and
 * is only for judging. If the rule changes because of it, it needs a new one.
 * An item is [source, title, excerpt]. `podcast` and `video` families have another kind, and items marked with a
 * language after the excerpt match the others of their event only with help from an AI.
 */
export const TUNED = {
  football: [
    [
      ['Daily Post', 'Norwick beat Harrowgate 3-1 to go top of the league', 'Two late goals from Tomas Elberg sent Norwick top after a tense evening at Carrow Lane.'],
      ['Sport Wire', 'Elberg scores twice as Norwick beat Harrowgate', 'Norwick are the new leaders after a 3-1 win against Harrowgate at Carrow Lane.'],
    ],
    [['Daily Post', 'Norwick beat Stanmere 2-0 to stay top of the league', 'Goals in each half kept Norwick in first place after a calm afternoon at Carrow Lane.']],
    [['Sport Wire', 'Harrowgate beat Stanmere 3-1 to leave the bottom three', 'Harrowgate won for the first time since October and left the relegation places.']],
  ],
  earthquakes: [
    [
      ['World Desk', 'Strong earthquake shakes northern Chile', 'A magnitude 6.8 earthquake struck near Iquique on Friday night, the national seismology centre said. No deaths were reported.'],
      ['Globe Radio', 'Magnitude 6.8 earthquake hits northern Chile near Iquique', 'People in Iquique ran into the streets when the quake struck on Friday night.'],
    ],
    [['World Desk', 'Strong earthquake shakes northern Japan', 'A magnitude 6.1 earthquake struck off Aomori on Saturday morning, the weather agency said. No tsunami warning was issued.']],
    [['Globe Radio', 'Earthquake in southern Peru leaves villages without power', 'A magnitude 5.9 quake cut electricity to several villages near Arequipa on Saturday.']],
  ],
  budgets: [
    [
      ['Daily Post', 'Parliament passes Lindqvist budget after all-night debate', 'The budget passed by 171 votes to 168. Finance minister Karin Lindqvist called it a fair compromise.'],
      ['The Ledger', 'Lindqvist budget passes by three votes', 'After an all-night debate parliament approved the budget of finance minister Karin Lindqvist by 171 to 168.'],
    ],
    [['Daily Post', 'Scottish parliament rejects budget after long debate', 'The budget of finance secretary Moira Kinnaird failed by four votes in Edinburgh.']],
    [['The Ledger', 'City council passes budget with cuts to libraries', 'Leeds councillors voted for a budget that closes six libraries from April.']],
  ],
  strikes: [
    [
      ['Daily Post', 'Train drivers announce five-day strike before Christmas', 'The union Aslef Nord said drivers at Northern Link will stop work from 18 December in a dispute over pay.'],
      ['City News', 'Northern Link drivers to strike for five days before Christmas', 'Trains will stop from 18 December after pay talks between Aslef Nord and Northern Link failed.'],
    ],
    [['Daily Post', 'Airport staff announce two-day strike before Christmas', 'Security workers at Bremerhaven airport will stop work on 20 and 21 December in a dispute over pay.']],
    [['City News', 'Bus drivers end strike after pay offer', 'Drivers at Metroline return to work on Monday after the company offered more pay.']],
  ],
  courts: [
    [
      ['Daily Post', 'Former mayor Aldo Ferrant jailed for four years over bribes', 'A court in Bruges found that Ferrant took money from a building company between 2017 and 2020.'],
      ['World Desk', 'Bruges court jails ex-mayor Ferrant for taking bribes', 'Aldo Ferrant must go to prison for four years. He had denied taking money from a building company.'],
    ],
    [['Daily Post', 'Former mayor of Ghent acquitted of taking bribes', 'A court found no proof that Lieve Maertens took money from a building company.']],
    [['World Desk', 'Aldo Ferrant will appeal, says lawyer', 'The lawyer of the former mayor said the sentence was far too harsh and that new witnesses would speak.']],
  ],
  phones: [
    [
      ['Tech Notes', 'Fennec unveils Halo 9 phone with a screen that repairs itself', 'The Halo 9 goes on sale in January from 799 euros. Small scratches close within a day, Fennec says.'],
      ['Gadget Hour', 'Fennec Halo 9: the phone that heals its own scratches', 'Fennec presented the Halo 9 on Thursday. The self-repairing screen is the main new feature of the 799 euro phone.'],
    ],
    [['Tech Notes', 'Fennec unveils Halo Watch with a battery for ten days', 'The watch goes on sale in February from 249 euros and measures sleep and steps.']],
    [['Gadget Hour', 'Orbit unveils Nova 4 phone with a screen that folds twice', 'The Nova 4 goes on sale in March from 1,299 euros.']],
  ],
  berlinPolice: [
    [
      ['City News', 'Police in Berlin arrest man after knife attack at Ostkreuz station', 'A 34-year-old was arrested on Friday evening. Two passengers were hurt at Ostkreuz.'],
      ['Daily Post', 'Two hurt in knife attack at Berlin Ostkreuz station', 'Police arrested a 34-year-old man on the platform on Friday evening.'],
    ],
    [['City News', 'Police in Berlin arrest woman after robbery at jeweller', 'A 27-year-old was arrested on Saturday after a jeweller in Charlottenburg was robbed.']],
    [['Daily Post', 'Berlin police arrest man after car chase through Neukölln', 'A 41-year-old without a licence drove through eleven red lights on Saturday night.']],
  ],
  rates: [
    [
      ['The Ledger', 'European Central Bank cuts interest rates to 1.75 per cent', 'The ECB lowered its main rate by a quarter point on Thursday. Inflation is close to its target.'],
      ['World Desk', 'ECB cuts interest rates by a quarter point', 'The European Central Bank lowered its main rate to 1.75 per cent on Thursday because inflation has slowed.'],
    ],
    [['The Ledger', 'Bank of England holds interest rates at 3.5 per cent', 'Five members of the committee voted to hold the main rate and four wanted a cut.']],
    [['World Desk', 'Swedish central bank cuts interest rates by a quarter point', 'The Riksbank lowered its main rate to 1.5 per cent on Wednesday because the economy has slowed.']],
  ],
  storms: [
    [
      ['Globe Radio', 'Storm Hedda cuts power to 40,000 homes in western Ireland', 'Winds of 140 km/h brought down trees and power lines in Galway and Mayo.'],
      ['Daily Post', 'Storm Hedda: 40,000 homes without power in Galway and Mayo', 'Repair teams are working through the night in western Ireland after winds of up to 140 km/h.'],
    ],
    [['Globe Radio', 'Storm Hedda closes ferry ports in Brittany', 'No ships will leave Roscoff and Saint-Malo before Sunday because of high waves.']],
    [['Daily Post', 'Snow cuts power to 12,000 homes in southern Norway', 'Heavy wet snow brought down power lines around Kristiansand.']],
  ],
  series: [
    [['Daily Post', 'Morning briefing: Friday 11 December', 'Good morning. Here is what you need to know today: the budget vote, the rail strike and a rescued otter.']],
    [['Daily Post', 'Morning briefing: Saturday 12 December', 'Good morning. Here is what you need to know today: the storm, the cup draw and a lost painting.']],
    [['Daily Post', 'Morning briefing: Sunday 13 December', 'Good morning. Here is what you need to know today: the summit, the marathon and a new bridge.']],
    [['World Desk', 'The week in pictures: lanterns, floods and a very large pumpkin', 'Our favourite photographs of the past seven days from around the world.']],
    [['World Desk', 'The week in pictures: snow, skaters and a runaway goat', 'Our favourite photographs of the past seven days from around the world.']],
  ],
  live: [
    [['World Desk', 'Ukraine war live: negotiators arrive in Geneva', 'Follow the latest updates from our correspondents.']],
    [['World Desk', 'Ukraine war live: drones damage power station in Odesa', 'Follow the latest updates from our correspondents.']],
    [['Globe Radio', 'Ukraine war: parliament in Kyiv extends mobilisation', 'Deputies voted for another ninety days.']],
    [['Daily Post', 'Live: Storm Ivo reaches the coast – latest updates', 'Follow the latest updates from our reporters.']],
    [['Daily Post', 'Live: Cup draw for the quarter-finals – latest updates', 'Follow the latest updates from our reporters.']],
  ],
  germanPolitics: [
    [
      ['Tagesecho', 'Bundestag beschließt Reform der Pflegeversicherung', 'Mit den Stimmen der Koalition hat der Bundestag die Pflegereform von Ministerin Jana Wolters beschlossen.'],
      ['Nordkurier Neu', 'Pflegereform: Bundestag stimmt Gesetz von Ministerin Wolters zu', 'Der Bundestag hat die Reform der Pflegeversicherung am Freitag beschlossen. Die Beiträge steigen ab Juli.'],
    ],
    [['Tagesecho', 'Bundestag beschließt Reform der Grundsteuer', 'Mit den Stimmen der Koalition hat der Bundestag neue Regeln für die Grundsteuer beschlossen.']],
    [['Nordkurier Neu', 'Bundesrat lehnt Reform der Krankenhäuser ab', 'Die Länder fordern mehr Geld für kleine Kliniken und schicken das Gesetz in den Vermittlungsausschuss.']],
  ],
  twoLanguages: [
    [
      ['World Desk', 'Ferry with 212 people runs aground off Gotland', 'All passengers of the ferry Visborg were taken to Nynäshamn on Saturday morning.'],
      ['Globe Radio', 'Passengers rescued after ferry Visborg runs aground off Gotland', 'All 212 people on board were taken to Nynäshamn on Saturday.'],
      ['Tagesecho', 'Fähre vor Gotland auf Grund gelaufen', 'Alle 212 Menschen an Bord der Visborg wurden am Samstagmorgen nach Nynäshamn gebracht.', 'de'],
    ],
    [['Tagesecho', 'Fischkutter vor Rügen gesunken', 'Die drei Männer an Bord wurden am Samstagmorgen nach Sassnitz gebracht.']],
  ],
  sameSource: [
    [
      ['Daily Post', 'Fire destroys Alhambra theatre in Dunmore', 'The roof of the Alhambra fell in shortly after midnight. Nobody was hurt.'],
      ['Daily Post', 'Alhambra theatre fire in Dunmore: what we know', 'Fire destroyed the 1911 theatre shortly after midnight. The cause is not known. Nobody was hurt.'],
      ['City News', 'Historic Alhambra theatre in Dunmore destroyed by fire', 'Fire crews could not save the building from 1911. Nobody was hurt.'],
    ],
    [['Daily Post', 'Fire destroys barn near Dunmore', 'Forty cows were led to safety on Friday before the roof fell in.']],
  ],
  space: [
    [
      ['Science Week', 'Lander Kestrel touches down near the south pole of the Moon', 'The European lander Kestrel sent its first picture eleven minutes after landing near the crater Shackleton.'],
      ['Tech Notes', 'European lander Kestrel lands near Moon south pole', 'Kestrel touched down by the crater Shackleton and sent a first picture eleven minutes later.'],
    ],
    [['Science Week', 'Rover Magpie finds ice near the south pole of the Moon', 'The Canadian rover drilled 40 centimetres into the floor of the crater Faustini.']],
    [['Tech Notes', 'European rocket Aquila lifts off with four weather satellites', 'The launch from Kourou was delayed twice by wind.']],
  ],
  podcasts: [
    [['The Long Table', 'Episode 88: How to bake bread at home with Petra Molnar', 'Every week Sam Okoro talks to people who make food. Subscribe wherever you get your podcasts.', 'podcast']],
    [['The Long Table', 'Episode 89: How to make cheese at home with Petra Molnar', 'Every week Sam Okoro talks to people who make food. Subscribe wherever you get your podcasts.', 'podcast']],
    [['Match Day', 'Norwick, Norwick, Norwick', 'Lena Byrne and Carl Voss on another weekend of football.', 'podcast']],
  ],
};

export const SECOND = {
  tennis: [
    [
      ['Daily Post', 'Marisol Vega wins Antwerp Open after three-hour final', 'Vega beat Hana Dvorska 7-5 6-7 7-6 and won her first title on grass.'],
      ['Sport Wire', 'Vega beats Dvorska in three-hour Antwerp final', 'Marisol Vega needed three tie-breaks and four match points for the title at the Antwerp Open.'],
    ],
    [['Sport Wire', 'Vega beats Lindholm to reach Antwerp final', 'Marisol Vega won the semi-final in two sets and now plays Hana Dvorska.']],
    [['Daily Post', 'Jonas Reuter wins Basel Open after two-hour final', 'Reuter beat Milan Kovar 6-4 6-4 and won his third title of the year.']],
  ],
  wildfires: [
    [
      ['World Desk', 'Wildfire near Coimbra forces 3,000 people to leave their homes', 'Firefighters from Spain are helping in central Portugal, where the fire has burned for two days.'],
      ['Globe Radio', 'Portugal: 3,000 people flee wildfire near Coimbra', 'Spanish firefighters joined the fight against the flames in central Portugal on Friday.'],
    ],
    [['World Desk', 'Wildfire near Athens forces 2,000 people to leave their homes', 'Strong winds drove the fire towards the suburbs of the Greek capital.']],
    [['Globe Radio', 'Portugal plans more forest rangers after wildfires', 'The government in Lisbon wants to hire 800 rangers before next summer.']],
  ],
  elections: [
    [
      ['World Desk', 'Social democrats win election in Slovenia', 'The party of Maja Kranjc received 34 per cent of the vote. Prime minister Bojan Zupan admitted defeat.'],
      ['Daily Post', 'Slovenia election: Kranjc and her social democrats win', 'Prime minister Bojan Zupan admitted defeat after the social democrats of Maja Kranjc received 34 per cent.'],
    ],
    [['World Desk', 'Social democrats lose election in Estonia', 'The liberals received 31 per cent of the vote. Prime minister Kadri Tamm admitted defeat.']],
    [['Daily Post', 'Slovenia: who is Maja Kranjc?', 'She grew up in Maribor, worked as a doctor and entered politics at 41.']],
  ],
  companies: [
    [
      ['The Ledger', 'Carmaker Veltro to cut 4,500 jobs in Turin', 'Veltro blames weak demand for electric cars. Unions called for protests on Monday.'],
      ['World Desk', 'Veltro cuts 4,500 jobs at its Turin plant', 'The carmaker said fewer people were buying electric cars. Unions plan protests.'],
    ],
    [['The Ledger', 'Carmaker Dorado to cut 2,000 jobs in Valencia', 'Dorado blames weak demand for electric cars. Unions called for talks.']],
    [['The Ledger', 'Veltro profit falls by a third', 'The carmaker earned 1.2 billion euros in the last quarter and lowered its forecast.']],
  ],
  museums: [
    [
      ['City News', 'Stolen Maes painting returns to Utrecht museum after 31 years', 'A retired plumber found The Lacemaker in an attic in Arnhem. It was stolen in 1995.'],
      ['Globe Radio', 'Plumber finds stolen Maes painting in Arnhem attic', 'The Lacemaker was stolen from a museum in Utrecht in 1995 and will return there.'],
    ],
    [['City News', 'Thieves steal three paintings from Utrecht museum', 'The alarm went off at four in the morning, but the thieves were gone within three minutes.']],
    [['Globe Radio', 'Arnhem museum reopens after three years of building work', 'The new wing shows modern art from the region.']],
  ],
  peace: [
    [
      ['World Desk', 'Government and rebels in Tavora sign ceasefire', 'The ceasefire starts at midnight. Both sides will exchange 400 prisoners, the mediator Ruth Adeyemi said in Nairobi.'],
      ['Globe Radio', 'Tavora ceasefire to start at midnight', 'Government and rebels signed the agreement in Nairobi. Mediator Ruth Adeyemi said 400 prisoners would go free.'],
    ],
    [['World Desk', 'Rebels in Tavora accuse government of breaking ceasefire', 'A spokesman said two villages had been shelled on Saturday.']],
    [['Globe Radio', 'First prisoners go free in Tavora', 'Sixty men arrived in the capital on Sunday, where their families were waiting.']],
  ],
  quakesAgain: [
    [['World Desk', 'Earthquake in Turkey: eleven dead in Malatya', 'Rescue teams are looking for people under the rubble after a magnitude 6.4 earthquake.']],
    [['World Desk', 'Earthquake in Iran: eleven dead in Kerman', 'Rescue teams are looking for people under the rubble after a magnitude 6.0 earthquake.']],
    [['Globe Radio', 'Why Turkey has so many earthquakes', 'Three plates meet under Anatolia. A geologist explains.']],
  ],
  titleCase: [
    [
      ['Tech Notes', 'Regulators Fine Pixelry 90 Million Euros For Tracking Children', 'The Irish Data Office Said The App Collected Locations Of Users Under 13.'],
      ['The Ledger', 'Pixelry fined 90 million euros for tracking children', 'The Irish data office found that the app stored the location of users under 13.'],
    ],
    [['Tech Notes', 'Regulators Fine Shoply 60 Million Euros For Fake Discounts', 'The French Competition Office Said The Site Invented Earlier Prices.']],
    [['The Ledger', 'Pixelry sues Irish data office over new rules', 'The company says the rules for apps go further than European law.']],
  ],
  german: [
    [
      ['Tagesecho', 'Güterzug entgleist bei Fulda: Strecke bis Montag gesperrt', 'Elf Wagen sprangen in der Nacht aus den Gleisen. Verletzt wurde niemand.'],
      ['Nordkurier Neu', 'Güterzug bei Fulda entgleist', 'Die Strecke zwischen Fulda und Kassel bleibt bis Montag gesperrt. Elf Wagen sind aus den Gleisen gesprungen.'],
    ],
    [['Tagesecho', 'Lastwagen brennt auf der A7 bei Fulda: Strecke gesperrt', 'Der Fahrer konnte sich retten. Die Autobahn bleibt bis zum Abend gesperrt.']],
    [['Nordkurier Neu', 'Güterzug bei Celle entgleist', 'Vier Wagen sind aus den Gleisen gesprungen. Die Strecke nach Hannover ist wieder frei.']],
  ],
  germanSeries: [
    [['Tagesecho', 'Nachrichten am Morgen: Was am Samstag wichtig wird', 'Die wichtigsten Themen des Tages im Überblick.']],
    [['Tagesecho', 'Nachrichten am Morgen: Was am Sonntag wichtig wird', 'Die wichtigsten Themen des Tages im Überblick.']],
    [['Nordkurier Neu', 'Wetter in Schleswig: Regen am Samstag', 'Im Tagesverlauf ziehen Schauer durch. Höchstwerte um 7 Grad.']],
    [['Nordkurier Neu', 'Wetter in Schleswig: Sonne am Sonntag', 'Im Tagesverlauf lockert es auf. Höchstwerte um 5 Grad.']],
  ],
  moreLive: [
    [['Daily Post', 'Election live: polls open in Slovenia', 'All news about the vote as it happens.']],
    [['Daily Post', 'Election live: counting begins in Estonia', 'All news about the vote as it happens.']],
    [['Sport Wire', 'LIVE: Norwick against Stanmere, minute by minute', 'Kick-off is at three. All goals here.']],
    [['Sport Wire', 'LIVE: Harrowgate against Ellmouth, minute by minute', 'Kick-off is at five. All goals here.']],
  ],
  french: [
    [
      ['Le Fil', 'Incendie dans une usine de Roubaix : deux blessés', 'Le feu a pris dans la nuit dans les ateliers de la société Textilor. Deux ouvriers ont été blessés.'],
      ['Globe Radio FR', "Roubaix : deux ouvriers blessés dans l'incendie de l'usine Textilor", "Le feu s'est déclaré dans la nuit de vendredi à samedi."],
    ],
    [['Le Fil', 'Incendie dans un immeuble de Lille : trois blessés', 'Le feu a pris au quatrième étage. Les habitants ont été relogés dans un gymnase.']],
    [['Globe Radio FR', 'Roubaix : le musée fête ses vingt ans', 'La Piscine ouvre ses portes gratuitement samedi et dimanche.']],
  ],
  twoLanguagesAgain: [
    [
      ['World Desk', 'Nobel laureate Ingrid Halvorsen dies aged 91', 'The Norwegian chemist Ingrid Halvorsen received the prize in 1987. She died in Trondheim.'],
      ['Science Week', 'Chemist Ingrid Halvorsen has died', 'The Nobel laureate of 1987 died in Trondheim at the age of 91.'],
      ['Tagesecho', 'Chemikerin Ingrid Halvorsen gestorben', 'Die Norwegerin erhielt 1987 den Nobelpreis. Sie starb mit 91 Jahren in Trondheim.', 'de'],
    ],
    [['Science Week', 'Nobel prize money rises to 12 million kronor', 'The foundation in Stockholm said its investments had done well.']],
  ],
  videos: [
    [['Harbour Workshop', 'Building a wooden boat, part 6: the keel', 'Plans and tools are listed below. Thanks to everyone who supports the channel.', 'video']],
    [['Harbour Workshop', 'Building a wooden boat, part 7: the planks', 'Plans and tools are listed below. Thanks to everyone who supports the channel.', 'video']],
    [['Harbour Workshop', 'Sharpening chisels without a machine', 'Plans and tools are listed below. Thanks to everyone who supports the channel.', 'video']],
  ],
  bridges: [
    [
      ['City News', 'Cyclist dies after crash with lorry on Marlow Bridge', 'The 52-year-old was on his way to work on Friday. The lorry driver was not hurt.'],
      ['Daily Post', 'Man, 52, killed in lorry crash on Marlow Bridge', 'The cyclist was on his way to work when he was hit on Friday morning.'],
    ],
    [['City News', 'Marlow Bridge closes for repairs until March', 'Cars and lorries must use the tunnel. Cyclists can use one lane.']],
    [['City News', 'Cyclist hurt in crash with bus on Station Road', 'The 19-year-old broke an arm on Saturday.']],
  ],
};

export const UNSEEN = {
  cycling: [
    [
      ['Sport Wire', 'Ravel wins mountain stage and takes yellow jersey', 'Luc Ravel rode away from the group on the Col de Brame and now leads by 41 seconds.'],
      ['Daily Post', 'Luc Ravel takes yellow jersey with solo win on Col de Brame', 'The Belgian attacked six kilometres from the top and leads the tour by 41 seconds.'],
    ],
    [['Sport Wire', 'Ravel keeps yellow jersey after flat stage', 'Luc Ravel finished safely in the group. Sprinter Emil Aas won in Montclar.']],
    [['Daily Post', 'Luc Ravel loses yellow jersey on Col de Brisson', 'The Belgian had a flat tyre and is now third, 18 seconds behind.']],
  ],
  kidnapping: [
    [
      ['World Desk', 'Kidnapped engineer Samir Haddad freed after 47 days', 'Haddad was found in good health near Port Amsel. Police arrested two men.'],
      ['Globe Radio', 'Engineer Samir Haddad free after 47 days', 'Police found him near Port Amsel and arrested two men. He is in good health.'],
    ],
    [['World Desk', 'Samir Haddad speaks for the first time about his 47 days in captivity', 'The engineer thanked his family and said he had counted the trains to keep track of time.']],
    [['Globe Radio', 'Two men charged with kidnapping Samir Haddad', 'The prosecutor in Port Amsel wants to begin the trial in spring.']],
  ],
  parliament: [
    [
      ['The Ledger', 'Danish parliament bans disposable vapes', 'The law takes effect in July. Shops face fines of up to 10,000 kroner.'],
      ['World Desk', 'Denmark bans disposable vapes from July', 'Parliament voted for the ban by a large majority. Shops that still sell them pay up to 10,000 kroner.'],
    ],
    [['The Ledger', 'Danish parliament rejects ban on fireworks', 'The proposal failed by nine votes. Cities can still make their own rules.']],
    [['World Desk', 'Belgium bans disposable vapes from January', 'It is the first country of the European Union to do so.']],
  ],
  volcano: [
    [
      ['Science Week', 'Volcano Katlar erupts in southern Iceland', 'Lava flows from a crack two kilometres long. The village of Vik was cleared on Sunday night.'],
      ['Globe Radio', 'Iceland: village of Vik cleared as Katlar erupts', 'The volcano opened a crack two kilometres long on Sunday night. Lava flows towards the sea.'],
    ],
    [['Science Week', 'People of Vik return home as Katlar calms down', 'The volcano in southern Iceland has been quiet for two days.']],
    [['Globe Radio', 'Ash from Katlar closes airports in Scotland', 'No flights will leave Edinburgh and Glasgow before noon.']],
    [['Science Week', 'Volcano Semira erupts in eastern Indonesia', 'Ash rose four kilometres into the air. Nobody was hurt.']],
  ],
  takeover: [
    [
      ['The Ledger', 'Brewer Halden buys rival Osterbeck for 2.3 billion euros', 'Halden pays 41 euros per share. The deal still needs approval from Brussels.'],
      ['Daily Post', 'Halden to buy Osterbeck in 2.3 billion euro beer deal', 'Brussels must still approve the takeover. Shareholders of Osterbeck receive 41 euros per share.'],
    ],
    [['The Ledger', 'Brussels examines takeover of Osterbeck by Halden', 'The Commission fears higher beer prices and will decide by March.']],
    [['The Ledger', 'Osterbeck shares rise on rumours of a takeover', 'The brewer did not want to comment on talks with rivals.']],
  ],
  germanFire: [
    [
      ['Tagesecho', 'Großbrand in Lagerhalle in Bremen-Walle', '120 Feuerwehrleute kämpften am Sonntagabend gegen die Flammen. Anwohner sollten Fenster geschlossen halten.'],
      ['Nordkurier Neu', 'Bremen-Walle: Lagerhalle in Flammen', '120 Feuerwehrleute waren am Sonntagabend bei dem Großbrand im Einsatz. Verletzt wurde niemand.'],
    ],
    [['Tagesecho', 'Großbrand in Reifenlager in Bremen-Hemelingen', '80 Feuerwehrleute waren am Montag im Einsatz. Die Rauchwolke war bis Oldenburg zu sehen.']],
    [['Nordkurier Neu', 'Nach Großbrand in Bremen-Walle: Polizei ermittelt wegen Brandstiftung', 'Eine Kamera hat zwei Personen auf dem Gelände gefilmt.']],
  ],
  summit: [
    [
      ['World Desk', 'Climate summit in Nairobi ends with deal on forests', 'After two extra days 180 countries agreed to a fund of 40 billion dollars for rainforests.'],
      ['Daily Post', '180 countries agree on forest fund at Nairobi climate summit', 'The fund of 40 billion dollars should protect rainforests. Talks ran two days longer than planned.'],
    ],
    [['World Desk', 'Climate summit in Nairobi goes into extra time', 'Delegates could not agree on money for rainforests on Friday.']],
    [['Daily Post', 'Climate summit in Nairobi opens with call for more money', 'The president of Kenya asked rich countries to pay for damage from floods.']],
  ],
  concerts: [
    [
      ['City News', 'Singer Nell Corrigan cancels concert in Cardiff after fall on stage', 'She broke a wrist on Saturday during the second song. Tickets will be refunded.'],
      ['Globe Radio', 'Nell Corrigan breaks wrist in fall on Cardiff stage', 'The singer fell during her second song on Saturday and cancelled the rest of the concert.'],
    ],
    [['City News', 'Nell Corrigan cancels concerts in Leeds and Glasgow', 'The singer must rest for three weeks, her doctors say.']],
    [['Globe Radio', 'Cardiff concert hall wins prize for best sound', 'The jury praised the wooden ceiling.']],
  ],
  release: [
    [
      ['Tech Notes', 'Larkspur 4.0 released with offline maps', 'Version 4.0 of the open-source navigation app works without a connection and is twice as fast.'],
      ['Gadget Hour', 'Navigation app Larkspur 4.0 brings offline maps', 'The open-source app no longer needs a connection. Version 4.0 is also twice as fast.'],
    ],
    [['Tech Notes', 'Larkspur 4.0.1 released with fixes for offline maps', 'The update repairs a crash when maps are deleted.']],
    [['Tech Notes', 'Bramble 4.0 released with offline search', 'Version 4.0 of the open-source notes app is twice as fast.']],
  ],
  spanish: [
    [
      ['El Faro Nuevo', 'Detenido en Vigo el capitán del pesquero Santa Olalla', 'La policía encontró 800 kilos de cocaína a bordo del barco.'],
      ['Radio Costa', 'Vigo: detenido el capitán del Santa Olalla con 800 kilos de cocaína', 'La droga estaba escondida a bordo del pesquero, según la policía.'],
    ],
    [['El Faro Nuevo', 'Detenidos en Vigo tres pescadores por pelea en el puerto', 'La policía llegó a las cuatro de la madrugada.']],
  ],
  columns: [
    [['Daily Post', 'Letters to the Daily Post: bins, buses and Brahms', 'Our readers write about the questions of the week. Write to us as well.']],
    [['Daily Post', 'Letters to the Daily Post: dogs, doctors and Dvorak', 'Our readers write about the questions of the week. Write to us as well.']],
    [['Tech Notes', 'Deals of the day: headphones from Orbit for 49 euros', 'We may earn money when you buy something through our links.']],
    [['Tech Notes', 'Deals of the day: keyboard from Orbit for 59 euros', 'We may earn money when you buy something through our links.']],
    [['Globe Radio', 'World news bulletin, 06:00', 'The latest news from around the world in five minutes.']],
    [['Globe Radio', 'World news bulletin, 07:00', 'The latest news from around the world in five minutes.']],
  ],
};
