---
name: read-as
description: >-
  Read a doc-canvas document as the person who will get it, such as a finance lead with two minutes or
  someone new to the team, looking at the page as well as the words, and leave their questions as
  comments. Use for /doc-canvas:read-as, or when the person asks how someone would read, take or react to
  a doc, or wants a doc tried on a reader before it is shared.
argument-hint: '[path.md] <who is reading>'
---

# Read as

Arguments: `$ARGUMENTS`

The doc is the one given, or the one the person has open (`list_docs` shows it). The rest of the
arguments say who reads. If nobody is named, take the reader the doc itself is written for, and say
which one you took. Do not ask first.

## 1. Settle who is reading

In a line or two for yourself: what this reader has to decide or do afterwards, what they already know,
what they do not, and how long they will give it. Take this from the person's words and the doc. Do not
make up facts about a real, named person: read as someone in their role.

## 2. Look before you read

Call `look {path}`. It shows the page as they get it. From the first picture alone, note what they would
think the doc is about and what it wants of them. Then see the rest with `page`:

- What does the eye go to first on each page, and is it the thing that matters to them?
- How far down is the first thing that they need: the ask, the number, the picture?
- Is there a page that is all text where a comparison, a process or a place is being described? Is there
  a picture that they would skip, because it repeats the sentence above it or takes a legend to read?
- Do the text and the picture next to it say the same thing, in the same words and numbers?

Use `look {path, blockId}` for a drawing whose labels or numbers matter to them.

## 3. Read as they do

`read_doc {path, range: all}`, from the top, and stop where they would stop. Mark where they would ask
"what does that mean", "says who", "so what", "and then what happens to me", or put it down.
`get_feedback` shows what others have already said. Do not say it again.

## 4. Leave at most seven comments

Choose the ones that would change what this reader does. Fewer is better. For each, `comment` on the
shortest passage it is about, or on the block for a picture:

- Say what the reader would think or ask at that point, then what would help. For example: "A finance
  lead stops here: is the 40,000 a year or in all? One word would settle it."
- One point in each. No praise, and nothing about taste.
- Start the first one with who is reading, so that the comments make sense to someone who was not told.

Change nothing in the doc. The person may ask for that next.

## 5. Report

In a few lines: who read it, what they would take away in one sentence, the one or two things that
matter most, and how many comments you left. If they would get what they need, say so and leave no
comments. Offer to make the changes as suggestions.
