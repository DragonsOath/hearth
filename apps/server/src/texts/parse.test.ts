import { describe, expect, it } from "vitest";
import {
  bareTitle,
  looserQueries,
  isReaction,
  isSmallTalk,
  parseAnswer,
  parseAsk,
  parseAsks,
  parseCancel,
  parseDecision,
  parseMoreSeasons,
  parseSeasonReply,
  parseStatus,
  plainTitle,
  readAiAnswer,
  readAiAnswers,
} from "./parse";

describe("reading a text by rule", () => {
  it("reads the plain ways people ask for a movie", () => {
    for (const text of [
      "can you get Dune",
      "Can you get Dune?",
      "hey can u add dune pls",
      "Could you download Dune please?",
      "Hey Jon, can you grab Dune when you get a chance",
      "any chance you could get Dune",
      "do you have Dune?",
      "I want to watch Dune",
      "we'd like Dune",
      "request: Dune",
      "Add Dune",
    ])
      expect(parseAsk(text)?.query, text).toBe("dune");
  });

  it("keeps a title of several words, and the year when one is named", () => {
    expect(parseAsk("can you get the movie Harbor Lights (2019)?")).toEqual({
      query: "harbor lights",
      type: "movie",
      year: 2019,
      confidence: "strong",
    });
    expect(parseAsk("could you add Dune part two")?.query).toBe("dune part two");
    // A year that is the whole title stays the title.
    expect(parseAsk("can you get 1917")?.query).toBe("1917");
    expect(parseAsk("can you get 1917")?.year).toBeUndefined();
  });

  it("reads the season someone asked for", () => {
    expect(parseAsk("can you get the new season of Tracker")).toEqual({
      query: "tracker",
      type: "tv",
      seasons: "latest",
      confidence: "strong",
    });
    expect(parseAsk("Can you add season 3 of Signal Hill?")).toMatchObject({
      query: "signal hill",
      type: "tv",
      seasons: [3],
    });
    expect(parseAsk("can you get Signal Hill seasons 1-3")?.seasons).toEqual([1, 2, 3]);
    expect(parseAsk("can you get Signal Hill seasons 1 and 2")?.seasons).toEqual([1, 2]);
    expect(parseAsk("can you get signal hill s2")?.seasons).toEqual([2]);
    expect(parseAsk("can you get the second season of Signal Hill")?.seasons).toEqual([2]);
    expect(parseAsk("can you get all seasons of Signal Hill")?.seasons).toBe("all");
    expect(parseAsk("do you have the whole series of Signal Hill")).toMatchObject({
      query: "signal hill",
      seasons: "all",
    });
  });

  it("knows a movie from a show when they say which", () => {
    expect(parseAsk("can you get the show Tracker")).toMatchObject({
      query: "tracker",
      type: "tv",
    });
    expect(parseAsk("can you get Tracker the movie")).toMatchObject({
      query: "tracker",
      type: "movie",
    });
    // A title that holds the word is kept whole; the shorter reading is only a second try.
    expect(parseAsk("can you get The Truman Show")).toMatchObject({
      query: "the truman show",
      alt: { query: "truman", type: "tv" },
    });
    expect(parseAsk("can you get the Dune movie")).toMatchObject({
      query: "the dune movie",
      alt: { query: "dune", type: "movie" },
    });
  });

  it("drops the media server and the politeness around a title", () => {
    expect(parseAsk("Can you put Harbor Lights on Plex please? Thanks!")).toMatchObject({
      query: "harbor lights",
      confidence: "strong",
    });
    expect(parseAsk("is Harbor Lights on the server yet")?.query).toBe("harbor lights");
  });

  it("leaves out where it streams and unsure words (owner 12-27)", () => {
    expect(parseAsk("Can you get the Harry Potter show on HBO")).toMatchObject({
      alt: { query: "harry potter", type: "tv" },
    });
    expect(parseAsk("can you get Dune on Netflix?")?.query).toBe("dune");
    expect(parseAsk("can you get Severance from Apple TV+")?.query).toBe("severance");
    expect(bareTitle("Idk Harry Potter")?.query).toBe("harry potter");
    expect(bareTitle("maybe Dune")?.query).toBe("dune");
    // A title that starts with It's keeps it.
    expect(bareTitle("It's Always Sunny in Philadelphia")?.query).toBe(
      "it's always sunny in philadelphia",
    );
  });

  it("offers shorter searches when nothing is called what they wrote", () => {
    expect(looserQueries("the harry potter show")).toEqual([
      "harry potter show",
      "harry potter",
      "harry",
    ]);
    expect(looserQueries("dune")).toEqual([]);
    // "that new dune movie": "new" only says when (website video, 12-27).
    expect(looserQueries("that new dune movie")).toEqual(["new dune movie", "dune movie", "dune"]);
  });

  it("finds the ask in the middle of a friendly text", () => {
    expect(parseAsk("Hey! Can you add Harbor Lights? Thanks so much")?.query).toBe("harbor lights");
  });

  it("says how sure it is: a movie word or the server makes it certain", () => {
    expect(parseAsk("can you get milk")?.confidence).toBe("weak");
    expect(parseAsk("can you get the movie Milk")?.confidence).toBe("strong");
    expect(parseAsk('can you get "Milk"')?.confidence).toBe("strong");
  });

  it("leaves ordinary conversation alone", () => {
    for (const text of [
      "running late, see you at 6",
      "lol",
      "Happy birthday!!",
      "did you see the game last night",
      "call me when you can",
      "can you get it",
      "can you get that",
      "Your code is 482913",
      "",
    ])
      expect(parseAsk(text), text).toBeUndefined();
  });

  it("never reads a very long text as a title", () => {
    expect(parseAsk(`can you get ${"word ".repeat(60)}`)).toBeUndefined();
    expect(
      parseAsk("can you get one two three four five six seven eight nine ten eleven"),
    ).toBeUndefined();
  });
});

describe("a bare title on a line that is only for requests", () => {
  it("takes a short text as the title", () => {
    expect(bareTitle("Dune part two")).toMatchObject({
      query: "dune part two",
      confidence: "weak",
    });
    expect(bareTitle("Signal Hill season 2")).toMatchObject({
      query: "signal hill",
      type: "tv",
      seasons: [2],
    });
  });
  it("never takes small talk, links or long texts", () => {
    for (const text of ["thanks!", "ok", "lol", "hi", "who is this", "https://example.com/x"])
      expect(bareTitle(text), text).toBeUndefined();
    expect(bareTitle("one two three four five six seven eight nine")).toBeUndefined();
  });
});

describe("the owner's YES or NO", () => {
  it("takes only a clear answer", () => {
    for (const yes of ["yes", "YES", "Yes.", "y", "1", "ok", "approve", "yep"])
      expect(parseDecision(yes), yes).toBe("approve");
    for (const no of ["no", "No!", "n", "2", "decline", "nope"])
      expect(parseDecision(no), no).toBe("decline");
    for (const other of ["yes please add two more", "maybe", "can you get Dune", "yes and no", ""])
      expect(parseDecision(other), other).toBeUndefined();
  });
});

describe("the answer to Ember's question", () => {
  const two = [
    { mediaType: "tv" as const, tmdbId: 1, title: "Tracker", year: 2024 },
    { mediaType: "movie" as const, tmdbId: 2, title: "Tracker", year: 2011 },
  ];
  it("takes a number, a year, or the kind", () => {
    expect(parseAnswer("1", two)).toBe(0);
    expect(parseAnswer("2", two)).toBe(1);
    expect(parseAnswer("the second one", two)).toBe(1);
    expect(parseAnswer("the 2011 one", two)).toBe(1);
    expect(parseAnswer("the show", two)).toBe(0);
    expect(parseAnswer("the movie please", two)).toBe(1);
  });
  it("takes yes only when one title was offered", () => {
    expect(parseAnswer("yes", [two[0]!])).toBe(0);
    expect(parseAnswer("yes", two)).toBeUndefined();
  });
  it("takes a no", () => {
    expect(parseAnswer("no", two)).toBe("none");
    expect(parseAnswer("neither", two)).toBe("none");
  });
  it("leaves anything else to be read as a title", () => {
    expect(parseAnswer("Tracker 2024 CBS", [])).toBeUndefined();
    expect(parseAnswer("9", two)).toBeUndefined();
    expect(parseAnswer("I meant Harbor Lights", two)).toBeUndefined();
  });
});

describe("titles as people type them", () => {
  it("compares without punctuation, accents, or a leading The", () => {
    expect(plainTitle("Dune: Part Two")).toBe("dune part two");
    expect(plainTitle("The Bear")).toBe("bear");
    expect(plainTitle("Amélie")).toBe("amelie");
    expect(plainTitle("Law & Order")).toBe("law and order");
    expect(plainTitle("Schitt's Creek")).toBe("schitts creek");
  });
});

describe("Ember's AI answer", () => {
  it("is taken only in the one shape it was asked for", () => {
    expect(
      readAiAnswer(
        '{"request": true, "title": "Tracker", "type": "tv", "seasons": "latest", "year": null}',
      ),
    ).toEqual({ query: "tracker", type: "tv", seasons: "latest", confidence: "strong" });
    expect(
      readAiAnswer(
        'Sure! {"request": true, "title": "Harbor Lights", "type": "movie", "seasons": null, "year": 2019}',
      ),
    ).toEqual({ query: "harbor lights", type: "movie", year: 2019, confidence: "strong" });
    expect(readAiAnswer('{"request": true, "title": "Signal Hill", "seasons": [2, 1, 2]}')).toEqual(
      {
        query: "signal hill",
        type: "tv",
        seasons: [1, 2],
        confidence: "strong",
      },
    );
  });
  it("is a clear no when it said so, and nothing at all when it said something else", () => {
    expect(readAiAnswer('{"request": false}')).toBe("no");
    expect(readAiAnswer('No. {"request": false, "title": null}')).toBe("no");
    expect(readAiAnswer("I think they want a movie.")).toBeUndefined();
    expect(readAiAnswer('{"request": true}')).toBeUndefined();
    expect(readAiAnswer('{"request": "true", "title": "Dune"}')).toBeUndefined();
    expect(readAiAnswer("{not json}")).toBeUndefined();
  });
});

describe("several titles in one text (owner 12-28)", () => {
  const queries = (t: string) => parseAsks(t).map((a) => a.query);
  it("reads every title asked for, in order", () => {
    expect(queries("Can you get Dune, Wicked and Severance?")).toEqual([
      "dune",
      "wicked",
      "severance",
    ]);
    expect(queries("can you get dune and wicked maybe even severance too")).toEqual([
      "dune",
      "wicked",
      "severance",
    ]);
    expect(queries("hey can you grab The Bear season 3 & Shogun")).toEqual(["the bear", "shogun"]);
    const two = parseAsks("Can you add the new season of Tracker and the movie Sinners please");
    expect(two).toMatchObject([
      { query: "tracker", seasons: "latest" },
      { query: "sinners", type: "movie" },
    ]);
  });
  it("one title stays one", () => {
    expect(queries("Can you get the Harry Potter series that is on HBO")).toHaveLength(1);
    expect(queries("can you get Dune")).toEqual(["dune"]);
    expect(parseAsks("running late, see you soon")).toEqual([]);
  });
  it("Ember can list several, and the old one-title answer still reads", () => {
    expect(
      readAiAnswers(
        '{"request": true, "titles": [{"title": "Dune", "type": "movie"}, {"title": "Wicked", "type": null}, {"title": "Dune"}]}',
      ),
    ).toEqual([
      { query: "dune", type: "movie", confidence: "strong" },
      { query: "wicked", confidence: "strong" },
    ]);
    expect(readAiAnswers('{"request": true, "title": "Dune"}')).toEqual([
      { query: "dune", confidence: "strong" },
    ]);
    expect(readAiAnswers('{"request": false}')).toBe("no");
  });
});

describe("how people text, past the request itself (owner 12-28)", () => {
  it("knows an iPhone reaction", () => {
    expect(isReaction("Loved “Got it: Dune”")).toBe(true);
    expect(isReaction('Liked "Approved: Dune. I\'ll text you when it lands."')).toBe(true);
    expect(isReaction("Laughed at “lol”")).toBe(true);
    expect(isReaction("Reacted 😂 to “Got it”")).toBe(true);
    expect(isReaction("Emphasized “yes”")).toBe(true);
    expect(isReaction("I loved Dune, can you get the sequel")).toBe(false);
  });
  it("knows small talk", () => {
    for (const t of ["thanks!", "Thank you so much", "lol", "👍", "❤️❤️", "ok", "you're the best"])
      expect(isSmallTalk(t)).toBe(true);
    for (const t of ["can you get Dune", "Dune part two", "thanks for Dune"])
      expect(isSmallTalk(t)).toBe(false);
  });
  it("reads a take-back, with or without a title", () => {
    expect(parseCancel("never mind")).toBe("");
    expect(parseCancel("nvm that")).toBe("");
    expect(parseCancel("Actually never mind Dune")).toBe("dune");
    expect(parseCancel("cancel the bear please")).toBe("the bear");
    expect(parseCancel("don't need harbor lights anymore")).toBe("harbor lights");
    expect(parseCancel("can you get Dune")).toBeUndefined();
  });
  it("reads a status question", () => {
    expect(parseStatus("Any update?")).toBe("");
    expect(parseStatus("did you get my request?")).toBe("");
    expect(parseStatus("Is Dune here yet?")).toBe("dune");
    expect(parseStatus("when will the bear be ready")).toBe("the bear");
    expect(parseStatus("can you get Dune")).toBeUndefined();
  });
  it("reads more seasons of the show just asked for", () => {
    expect(parseMoreSeasons("season 2 too")).toEqual([2]);
    expect(parseMoreSeasons("and seasons 3-4 as well please")).toEqual([3, 4]);
    expect(parseMoreSeasons("oh and the new season")).toBe("latest");
    expect(parseMoreSeasons("season 2 of the bear")).toBeUndefined();
  });
  it("reads a list, one title per line", () => {
    expect(parseAsks("Can you get:\n1. Dune\n2. Arcane\n3. The Bear").map((a) => a.query)).toEqual([
      "dune",
      "arcane",
      "the bear",
    ]);
    expect(parseAsks("can you get these\n- dune\n- arcane\nthanks!").map((a) => a.query)).toEqual([
      "dune",
      "arcane",
    ]);
  });
});

describe("the next season (owner 12-29)", () => {
  it("tells 'the next season' from 'the new season'", () => {
    expect(parseAsk("Can you get the next season of The Stick?")).toMatchObject({
      query: "the stick",
      type: "tv",
      seasons: "next",
    });
    expect(parseAsk("can you get the new season of The Stick")).toMatchObject({
      seasons: "latest",
    });
    expect(parseMoreSeasons("and the next season too")).toBe("next");
  });
  it("reads the answer to an offer of seasons", () => {
    expect(parseSeasonReply("yes")).toBe("yes");
    expect(parseSeasonReply("Yes please!")).toBe("yes");
    expect(parseSeasonReply("both")).toBe("yes");
    expect(parseSeasonReply("all")).toBe("all");
    expect(parseSeasonReply("all of them")).toBe("all");
    expect(parseSeasonReply("2")).toEqual([2]);
    expect(parseSeasonReply("2 and 3")).toEqual([2, 3]);
    expect(parseSeasonReply("just 2")).toEqual([2]);
    expect(parseSeasonReply("just season 2")).toEqual([2]);
    expect(parseSeasonReply("seasons 2, 3 and 4")).toEqual([2, 3, 4]);
    expect(parseSeasonReply("2-4")).toEqual([2, 3, 4]);
    expect(parseSeasonReply("season two please")).toEqual([2]);
    expect(parseSeasonReply("no")).toBe("no");
    expect(parseSeasonReply("nah never mind")).toBe("no");
    expect(parseSeasonReply("the bear")).toBeUndefined();
    expect(parseSeasonReply("2 broke girls")).toBeUndefined();
  });
});
