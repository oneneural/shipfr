---
title: "Body with every kind of syntax"
status: ready
---

| Column | Aligned | Right |
| :----- | :-----: | ----: |
| a      |    b    |     c |
| long cell with `code` and **bold** | ~~struck~~ | 1 |

- level one
  - level two
    1. ordered three
       - [x] done task
       - [ ] open task

```markdown
---
status: done
title: "frontmatter-like lines inside a fence"
---
```

~~~yaml
status: blocked
~~~

---

<details>
<summary>HTML block</summary>

<div class="note">Inline <span>HTML</span></div>
</details>

A footnote reference[^1] and a wiki link [[Authentication Spec]] and math $e^{i\pi} + 1 = 0$.

$$
\int_0^1 x\,dx
$$

:::warning
A directive ShipFR does not know.
:::

{% raw %}Template syntax{% endraw %} and <!-- an HTML comment -->

[^1]: The footnote text.
