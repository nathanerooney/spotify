# Local research library

Start with the [people index](../people/index.json), the [source registry](sources.json), and the [recording catalog](../catalog.json). The [Armstrong pilot](../people/louis-armstrong-facts.json) turns existing research into claims that the book, portraits, and listening guides can all cite. The [Henderson pilot](armstrong-henderson.md) shows a local lookup and what still needs research.

## Adding or reusing a claim

1. Find the claim in the relevant person's facts file. Follow its evidence to a specific source and locator, then read the local notes for context and limitations.
2. Check the scope of the claim before reusing it. A memoir can establish what a musician remembered. A newspaper can establish what it printed. An institutional biography may summarize an underlying document we still need to inspect.
3. Use the local collection as a starting point. Search for deeper evidence when it could improve the account, even when a claim already has a citation. This includes consulting an original interview or document, looking for another participant’s perspective, and checking newer scholarship. Record new findings with a stable claim ID and evidence references. Use the [book bibliography](../BOOK-SOURCES.md) for publication details and the relevant Markdown research note for findings, conflicts, and the portion consulted.
4. Cite the relevant source and locator in the manuscript. Record significant uses in the local research notes when another writer would benefit from seeing where the book has already covered the subject.

For a manuscript passage, record open questions and listening evidence with the relevant source or session notes. Update its [outline entry](../BOOK-OUTLINE.md#reading-the-status-columns) using the [four editorial checks](../BOOK-VOICE.md#passage-status). A verified recording match may still need close listening for the passage.

## File conventions

Each fact has an ID, a claim, a status, one or more people, and evidence with a source ID and locator. Add an event or testimony date at the precision supported by the evidence using `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`. Omit the date when the local research cannot support one. Identify a testimony date or a date discussed within a testimony in the claim or its qualification. Other optional references include organizations, places, and recording IDs from the catalog.

| Status | Use |
| --- | --- |
| `documented` | A document, contemporary report, or session record supports the claim. Note access through a reproduction or published description where applicable. |
| `reported` | A secondary or institutional account supports the claim. Independent corroboration has yet to be established here. |
| `corroborated` | Independent accounts support the same claim. |
| `recollection` | An attributed retrospective account establishes what someone remembered or reported. |
| `disputed` | The evidence supports conflicting accounts or credits. Preserve the alternatives and their sources. |
| `inferred` | An inference from identified evidence. Explain the reasoning in a qualification or note. |
| `unverified` | A research lead awaiting verification. |

Use Markdown for interpretation, source digests, and editorial decisions. Use stable slugs for people, organizations, and places so that a single claim can appear in several generated views. A slug can be used before it has its own profile. Record shared events once and list the people involved. Keep large or licensed source copies in a private library where permitted. Store their bibliographic metadata, locators, and research notes here.

## Generate indexes

From the repository root, run `node jazz-history/research/index.mjs` to validate references and emit chronology and relationship indexes as JSON. Pass an entity ID such as `fletcher-henderson` to retrieve the full claims linked to that entity. The indexes are generated on demand from the facts files.
