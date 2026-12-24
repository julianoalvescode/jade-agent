# Slicing work and writing criteria

## 1. What a good slice is

- A vertical slice cuts through every layer needed (UI, API, data, rules) to give one observable outcome. It can be demoed and shipped alone.
- Reject cuts by layer ("create table", "build endpoint", "build screen") and by task ("write tests"). Those are tasks inside a slice.
- Each slice has: a one-line outcome, its own criteria, a dependency note, and the smallest data or rule set that makes it real.

## 2. When to split

Split when any of these is true: more than one sprint; the title has "and" joining two outcomes; criteria exceed about 8; several user roles or paths; unknown parts that block estimation; the first demo is far away.

## 3. Pattern order

Try in this order and stop at the first that gives slices of similar value. Based on the Humanizing Work flowchart and the SPIDR set.

| # | Pattern | Cut by | Example |
| --- | --- | --- | --- |
| 0 | Preparation | Is the story understood and small enough already? | If yes, stop. |
| 1 | Workflow steps (Path) | Thin end-to-end flow first, then extra steps | Checkout: pay with one method end to end, then add review step |
| 2 | Business rule variations (Rules) | One rule at a time | Discount: fixed value first, then tiered, then capped |
| 3 | Major effort | The first simple case carries the heavy setup | First payment provider carries the integration; others are small |
| 4 | Simple and complex | Simplest version first | Search by one field, then filters |
| 5 | Variations in data (Data) | One data type or source at a time | Import CSV first, then XLSX |
| 6 | Data entry methods (Interface) | Simple UI first, rich UI later | Plain field first, date picker later |
| 7 | Defer performance | Make it work, then make it fast | Correct result first, then caching target |
| 8 | Operations (CRUD) | Create, read, update, delete as separate slices | View list, then add, then edit |
| 9 | Spike | Unknown blocks everything | Time-boxed question with a written answer |

Other cuts that often work: happy path vs error and edge cases; role or tenant; platform or browser (Interface); read-only before write; manual before automatic.

If no pattern gives balanced slices, the story may be wrongly framed. Return to the PO with the question "what is the smallest thing that would still help the user?".

## 4. Writing acceptance criteria

- Write what is observable, not how it is built. No component or class names unless the contract demands them.
- One criterion = one behavior. Short, testable, with numbers, limits and messages where they matter.
- Cover: happy path, validation, empty state, error state, permission, boundary values, and what must NOT happen.
- Use rule-style bullets for simple rules. Use Gherkin when examples clarify a rule with several conditions.

### Gherkin rules (English or the ticket's language)

- A scenario is one example of one behavior. Given = starting context, When = one meaningful event, Then = observable outcome. Keep steps in the domain language, not UI clicks, unless the click is the behavior.
- Prefer a declarative step ("When the customer pays with an expired card") over a procedural list of field entries.
- Only one When per scenario. Avoid a long chain of Given steps; move shared setup into Background only if every scenario needs it.
- Group scenarios under a Rule when they illustrate one business rule. Use Scenario Outline with an Examples table for the same behavior over several values.
- Titles state the rule or the outcome, not "Test 1".
- No technical detail in steps (selectors, SQL, endpoints) unless the scenario is about the contract.
- Match the project's existing test-case style (title pattern, language, numbering). The convention in the repo or the tracker beats this guidance.
- For a full scenario matrix (states, boundaries, concurrency), use `jade-test-scenarios`.

Example:

```
Rule: Discount applies from 100 upward
  Scenario: Order of exactly 100 gets the discount
    Given a cart totaling 100.00
    When the customer reviews the order
    Then a 10% discount is shown
```

## 5. Slice output

For each slice:

```
S1 <outcome in one line>
   In: <rules, screens, endpoints>   Out: <deferred to S2/S3>
   Criteria: <3-6 bullets or scenarios>
   Depends on: <none | ticket | answer to Q2>
   Risk: <low | what>
```

Order: first the slice that proves the riskiest assumption end to end, then value, then polish. Name the first slice that can be demoed.

## 6. Checks after slicing

- Each slice passes INVEST (Independent where possible, Valuable, Small, Testable).
- The union of slices equals the original scope, with out-of-scope items named.
- No slice is only technical. If one is, it is a task inside another slice, or a spike.
- Ticket links: parent and children only if the user asked to create or link them.
