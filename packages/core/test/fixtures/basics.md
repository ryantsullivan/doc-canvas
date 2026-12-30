---
title: Expense approvals
status: draft
---

# Expense approvals

A paragraph with **bold**, *italic*, ~~strike~~, `code`, a [link](https://example.com "Title") and **bold with *nested italic* inside**.

## Lists

- One
- Two
  - Nested
- Three

1. First

2. Second

3. Loose third

- [ ] Open task
- [x] Done task

> A quote
> over two lines.

> [!NOTE]
> Callouts render in GitHub.

> [!WARNING]
> Careful.
>
> Second paragraph.

```ts
const x: number = 1;
```

---

| Name | Count |  Note  |
| :--- | ----: | :----: |
| A    |     1 |    x   |
| B    |     2 | y<br>z |

![A diagram](docs/img.png)

Text with a footnote.[^1] And inline math $a^2 + b^2$.

[^1]: The note.

$$
E = mc^2
$$

<details>
<summary>More detail</summary>

Hidden **text**.

</details>

:::diagram{id=flow}
![Flow of approvals](expense.canvas/diagrams/flow.svg)
:::

:::chart{type=line x=quarter y=revenue title="Revenue by quarter"}
```csv
quarter,revenue
Q1,10
Q2,12
```
:::

:::chart{type=bar src=visits.csv x=month y=visits title="Visits fell in June" subtitle="All sites, by month" highlight="June | July" notes="June: Closed for a week | July: Open" lines="20%: Target" zones="bad below 20%: Too few"}
:::

:::embed{src=costs.sheet kind=sheet view="Unit costs!A1:B9" height=320 title="Unit costs"}
:::

[ref]: https://example.com

Some <mark>highlighted</mark> text and a line\
break.

Time is 10:30 and note:this stays text.

[![Build](https://ci.example/badge.svg)](https://ci.example/builds) [![Docs](https://docs.example/badge.svg)](https://docs.example)
