import { saveEdit } from "../src/zotero/apis";
import { noteHTML } from "../src/zotero/importer";
import { assert } from "chai";
import {
  classifyItemType,
  mergeExtra,
  s2ToZotero,
  splitName,
} from "../src/zotero/s2ToZotero";
import type { S2Paper } from "../src/s2/types";
import {
  normalizeTitle,
  idsFromPaper,
  withInputIds,
  parseIdentifier,
} from "../src/zotero/identifiers";
import { decodeEntities } from "../src/utils/text";
import { compactPaper, trimRawPaper, compactSnippet } from "../src/s2/fields";
import { ARXIV_ONLY, ATTENTION, DEEP_LEARNING } from "./fixtures";

describe("undo labels", function () {
  it("stages a single affected item using a built-in Zotero action", async function () {
    let received: unknown;
    const item = {
      saveTx: async (options: unknown) => {
        received = options;
        return true;
      },
    } as unknown as Zotero.Item;
    await saveEdit(item, "add-to-collection");
    assert.deepEqual(received, {
      undoAction: "undo-action-add-to-collection",
      undoActionArgs: { count: 1 },
    });
  });
});

describe("s2ToZotero", function () {
  it("decodes metadata once and leaves the raw response and URLs alone", function () {
    const raw = {
      ...DEEP_LEARNING,
      title: "A &amp; B",
      abstract: "&#x1F4DA; &amp;lt;",
      url: "https://example.org/?p=1&amp;q=2",
      journal: { name: "A &amp; B" },
      authors: [{ name: "A O&#8217;Brian", authorId: null }],
    };
    assert.equal(normalizeTitle(raw.title), normalizeTitle("A & B"));
    const mapped = s2ToZotero(raw);
    assert.equal(mapped.fields.publicationTitle, "A & B");
    assert.equal(mapped.fields.abstractNote, "📚 &lt;");
    assert.equal(mapped.creators[0].lastName, "O’Brian");
    assert.equal(mapped.fields.url, raw.url);
    assert.equal(compactPaper(raw)?.title, "A & B");
    assert.equal(trimRawPaper(raw).title, "A &amp; B");
    assert.equal(
      decodeEntities("&#xD800; &#9999999; &unknown;"),
      "&#xD800; &#9999999; &unknown;",
    );
  });

  it("maps a journal article", function () {
    const m = s2ToZotero(DEEP_LEARNING);
    assert.equal(m.itemType, "journalArticle");
    assert.equal(m.fields.title, "Deep Learning");
    assert.equal(m.fields.publicationTitle, "Nature");
    assert.equal(m.fields.volume, "521");
    assert.equal(m.fields.pages, "436-444");
    assert.equal(m.fields.DOI, "10.1038/nature14539");
    assert.equal(m.fields.date, "2015-05-27");
    assert.deepEqual(m.creators[2], {
      firstName: "Geoffrey E.",
      lastName: "Hinton",
      creatorType: "author",
    });
    assert.include(
      m.extra,
      "S2 Paper ID: a4cec122a08216fe8a3bc19b22e78fbaea096256",
    );
    assert.include(m.extra, "CorpusID: 1779661");
  });

  it("maps a conference paper that also has an arXiv id", function () {
    const m = s2ToZotero(ATTENTION);
    assert.equal(m.itemType, "conferencePaper");
    assert.equal(
      m.fields.proceedingsTitle,
      "Neural Information Processing Systems",
    );
    assert.isUndefined(m.fields.volume, "arXiv pseudo-volume is dropped");
    assert.include(m.extra, "arXiv: 1706.03762");
  });

  it("maps an arXiv-only paper to a preprint", function () {
    const m = s2ToZotero(ARXIV_ONLY);
    assert.equal(m.itemType, "preprint");
    assert.equal(m.fields.repository, "arXiv");
    assert.equal(m.fields.archiveID, "arXiv:2401.00001");
    assert.equal(m.fields.url, "https://arxiv.org/abs/2401.00001");
    assert.isUndefined(m.fields.abstractNote);
    assert.deepEqual(m.creators[0], {
      firstName: "Ludwig",
      lastName: "van Beethoven",
      creatorType: "author",
    });
  });
});

// [what it is, paper, expected type, certain]
const TYPE_CASES: Array<[string, Omit<S2Paper, "paperId">, string, boolean]> = [
  [
    // Saved as a journal article before; S2 had no type for it
    "IEEE conference DOI, no type from S2",
    {
      externalIds: { DOI: "10.1109/ICPSAsia55496.2022.9949832" },
      venue:
        "2022 IEEE/IAS Industrial and Commercial Power System Asia (I&CPS Asia)",
      publicationTypes: null,
    },
    "conferencePaper",
    true,
  ],
  [
    "IEEE conference DOI that S2 files as a journal article",
    {
      externalIds: { DOI: "10.1109/PESGM58988.2026.11693499" },
      venue: "IEEE Power & Energy Society General Meeting",
      publicationTypes: ["JournalArticle"],
    },
    "conferencePaper",
    true,
  ],
  [
    "IEEE journal DOI",
    {
      externalIds: { DOI: "10.1109/TPWRS.2020.2971234" },
      venue: "IEEE Transactions on Power Systems",
      publicationTypes: null,
    },
    "journalArticle",
    false,
  ],
  [
    "a journal with Proceedings in its name",
    {
      externalIds: { DOI: "10.1109/JPROC.2015.2494218" },
      venue: "Proceedings of the IEEE",
      publicationTypes: [],
    },
    "journalArticle",
    false,
  ],
  [
    "conference venue name, no type from S2",
    {
      venue: "International Conference on Machine Learning",
      publicationTypes: null,
    },
    "conferencePaper",
    true,
  ],
  [
    "workshop named only in publicationVenue",
    {
      publicationVenue: {
        name: "NeurIPS Workshop on Tackling Climate Change",
      },
    },
    "conferencePaper",
    true,
  ],
  [
    // The venue name is only consulted when S2 is silent
    "S2 says journal article, venue mentions a symposium",
    {
      venue: "Symposium on Theory of Computing Review",
      publicationTypes: ["JournalArticle"],
    },
    "journalArticle",
    true,
  ],
  [
    "S2 venue type journal",
    { publicationVenue: { name: "Nature", type: "journal" } },
    "journalArticle",
    true,
  ],
  ["nothing known", {}, "journalArticle", false],
  [
    "S2 type Conference",
    { publicationTypes: ["JournalArticle", "Conference"] },
    "conferencePaper",
    true,
  ],
  ["book", { publicationTypes: ["Book"] }, "book", true],
];

describe("classifyItemType", function () {
  for (const [label, p, itemType, certain] of TYPE_CASES) {
    it(`${label} → ${itemType}`, function () {
      assert.deepEqual(classifyItemType({ paperId: "x", ...p }), {
        itemType,
        certain,
      });
    });
  }

  it("maps a detected conference paper's venue to proceedingsTitle", function () {
    const m = s2ToZotero({ paperId: "x", ...TYPE_CASES[0][1] });
    assert.equal(m.itemType, "conferencePaper");
    assert.match(m.fields.proceedingsTitle, /Power System Asia/);
    assert.isUndefined(m.fields.publicationTitle);
  });
});

describe("splitName", function () {
  it("handles comma form, single names and suffixes", function () {
    assert.deepEqual(splitName("Curie, Marie"), {
      firstName: "Marie",
      lastName: "Curie",
      creatorType: "author",
    });
    assert.equal(splitName("Plato").lastName, "Plato");
    assert.equal(splitName("Martin Luther King Jr.").lastName, "King Jr.");
  });
});

describe("compactSnippet", function () {
  it("keeps the text and a usable paper id, drops the disclaimer", function () {
    const row = compactSnippet({
      score: 0.56,
      snippet: {
        text: "We describe deployed models.",
        snippetKind: "body",
        section: "Conclusion",
      },
      paper: {
        corpusId: "19170988",
        title: "Construction of the Literature Graph in Semantic Scholar",
        authors: Array.from({ length: 10 }, (_, i) => `Author ${i}`),
        openAccessInfo: { disclaimer: "Notice: …" },
      } as any,
    });
    assert.deepEqual(row.paper.id, "CorpusId:19170988");
    assert.equal(row.kind, "body");
    assert.lengthOf(row.paper.authors, 9);
    assert.equal(row.paper.authors[8], "+2 more");
    assert.notProperty(row.paper, "openAccessInfo");
  });
});

describe("mergeExtra", function () {
  it("adds only missing keys", function () {
    assert.equal(
      mergeExtra("CorpusID: 1\nfoo", ["CorpusID: 2", "S2 Paper ID: abc"]),
      "CorpusID: 1\nfoo\nS2 Paper ID: abc",
    );
    assert.equal(mergeExtra("", ["A: 1"]), "A: 1");
    assert.equal(
      mergeExtra("DOI", ["DOI: 10.1/first", "doi: 10.1/other"]),
      "DOI\nDOI: 10.1/first",
    );
  });
});

describe("parseIdentifier", function () {
  const cases: Array<[string, string]> = [
    ["DOI:10.1038/NATURE14539", "DOI:10.1038/nature14539"],
    ["https://doi.org/10.1038/nature14539", "DOI:10.1038/nature14539"],
    ["10.1038/nature14539", "DOI:10.1038/nature14539"],
    [
      "https://doi.org/10.1038%2Fnature14539?from=web#sec",
      "DOI:10.1038/nature14539",
    ],
    ["URL:https://dx.doi.org/10.1234/a%28b%29#part", "DOI:10.1234/a(b)"],
    ["10.1234/series(1)).", "DOI:10.1234/series(1)"],
    ["10.1234/series(1);", "DOI:10.1234/series(1)"],
    ["10.1234%2Fab%cd", "DOI:10.1234/ab%cd"],
    [
      "https://example.org/doi.org/10.1234/a",
      "URL:https://example.org/doi.org/10.1234/a",
    ],
    ["arXiv:1706.03762v5", "ARXIV:1706.03762"],
    ["https://arxiv.org/abs/1706.03762v2", "ARXIV:1706.03762"],
    ["https://arxiv.org/pdf/1706.03762.pdf", "ARXIV:1706.03762"],
    ["1706.03762", "ARXIV:1706.03762"],
    ["arXiv:2401.00001v2 [cs.LG]", "ARXIV:2401.00001"],
    ["2401.00001 [cs.LG]", "ARXIV:2401.00001"],
    ["https://arxiv.org/html/2401.00001v3#S1", "ARXIV:2401.00001"],
    ["https://arxiv.org/e-print/hep-th/9901001v1?x=1", "ARXIV:hep-th/9901001"],
    [
      "https://notarxiv.org/abs/2401.00001",
      "URL:https://notarxiv.org/abs/2401.00001",
    ],
    ["CorpusId:13756489", "CorpusId:13756489"],
    [
      "204E3073870FAE3D05BCBC2F6A8E263D9B72E776",
      "204e3073870fae3d05bcbc2f6a8e263d9b72e776",
    ],
    ["PMID:26017442", "PMID:26017442"],
    ["pmid: 26017442", "PMID:26017442"],
    ["pmcid:2323736", "PMCID:2323736"],
    [
      "https://www.nature.com/articles/x",
      "URL:https://www.nature.com/articles/x",
    ],
    // S2 answers 400 to a doi.org URL behind `URL:`, so we unwrap it
    [
      "URL:https://doi.org/10.1016/j.tra.2023.103774",
      "DOI:10.1016/j.tra.2023.103774",
    ],
    ["url:https://arxiv.org/abs/1706.03762v2", "ARXIV:1706.03762"],
    ["URL:10.1038/nature14539", "DOI:10.1038/nature14539"],
    [
      "URL: https://www.nature.com/articles/x",
      "URL:https://www.nature.com/articles/x",
    ],
  ];
  for (const [input, expected] of cases) {
    it(`${input} → ${expected}`, function () {
      assert.equal(parseIdentifier(input).s2Query, expected);
    });
  }
});

describe("identifier merging", function () {
  it("keeps input IDs without mutating sparse S2 responses", function () {
    const parsed = parseIdentifier("DOI:10.1234/Example");
    const result = { paperId: "ABC", externalIds: null };
    const merged = { ...parsed, ...idsFromPaper(result) };
    assert.equal(merged.doi, "10.1234/example");
    assert.equal(merged.s2Id, "abc");
    assert.notProperty(merged, "arxiv");
    const paper = withInputIds(result, { ...parsed, arxiv: "2401.00001" });
    assert.deepEqual(paper.externalIds, {
      DOI: "10.1234/example",
      ArXiv: "2401.00001",
    });
    assert.isNull(result.externalIds);
  });

  it("uses the resolved DOI when the service supplies it", function () {
    const paper = withInputIds(
      { paperId: "abc", externalIds: { DOI: "10.1234/new" } },
      { doi: "10.1234/old" },
    );
    assert.equal(paper.externalIds?.DOI, "10.1234/new");
  });
});

describe("notes", function () {
  it("preserves supported rich text and escapes plain-text inequalities", function () {
    assert.equal(
      noteHTML("<0.05 & >0.001\r\n<2020"),
      "<p>&lt;0.05 &amp; &gt;0.001<br/>&lt;2020</p>",
    );
    assert.equal(noteHTML("<p class='a'>value</p>"), "<p class='a'>value</p>");
    assert.equal(noteHTML("<p-value"), "<p>&lt;p-value</p>");
  });
});
