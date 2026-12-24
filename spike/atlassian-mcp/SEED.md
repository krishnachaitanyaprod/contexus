# Seed content for the Atlassian spike

Everything here is fictional: a made-up tea shop, **Brightleaf Tea Co.**, whose cart code is the repository fixture in `js/test/fixtures/tests/web/src` (`addToCart`, `cartTotal`, `total`, `discount`, `POST /cart`, `DELETE /cart/:sku`). This lets the same content test the links between documents and code later.

Each item has a **check word**, such as `SHOP1-ALDER`. Type the words exactly. They show whether a reply holds the full, unchanged text, and which version it came from. Words ending in `MUST-NOT-APPEAR` are in places Contexus must never harvest (Confluence comments and attachments).

The work is done in rounds. Do round 0 and round 1, then tell me. I sign in and read everything, then ask for round 2, and so on. Each later round needs a sync in between, so please don't do them early.

---

## Free plan first (decision of 2026-12-23)

Sign-in, full harvesting and incremental sync are checked on the **Free** plan first. The Standard trial waits until permission revocation is tested. On Free the minimum is:

- **Identity:** you sign in as yourself. Robin Tester, and the check that a non-admin can approve the access, wait for Standard.
- **Jira:** only KAN. Create SHOP-1 to SHOP-4. Skip SHOP-5 and VEND-1, which are only there to be moved to VEND. On SHOP-2, write all three comments yourself and @mention yourself in the second one.
- **Confluence:** BSHOP with *Pricing rules*, *Cart service design*, *Cart API: remove item* and *Holiday promo 2026*. Skip *Supplier terms*, which is only there to be restricted.
- **Round 2:** as written, except step 7, the move to VEND.
- **Round 3 on Free:** delete SHOP-4, trash and then purge the promo page, and finally remove the "Contexus" connected app from your own account. Restricting a page and removing a person from a project wait for Standard.

## Round 0: site and people

1. **Site.** Create an Atlassian Cloud site with Jira and Confluence on the **Standard trial**, not Free. Free has no page restrictions, so it can't test loss of access. You are the site's admin.
2. **Test identity.** Invite a second account from an email address you control. Give it a fictional name, for example **Robin Tester**.
   - Product access: Jira user and Confluence user.
   - **No admin role of any kind.**
   - The spike signs in as this account only, never as you.
3. **Rovo MCP settings.** Open Atlassian Administration → Rovo (or Apps → AI settings) → Rovo MCP server. **Don't change anything.** Write down:
   - whether "Atlassian supported domains" is on;
   - what the Domains tab lists;
   - which tool groups are on;
   - whether "Allow tools that use Rovo credits" is on.
4. **Credit meter.** Open the Rovo credits usage page in Atlassian Administration and write down the current figure, including any "Teamwork Graph" line. Include the date and time.

## Round 1: initial content

### Jira

Use the existing project `KAN` as the shop project, and create one more **team-managed** project:

| Project | Key | Access | Members |
|---|---|---|---|
| (existing) | `KAN` | Open | everyone |
| Brightleaf Vendors | `VEND` | **Private** | you and Robin Tester |

Below, "SHOP-1" to "SHOP-6" mean the KAN issues you create in that order; write down the key each one gets (for example KAN-4 if KAN-1 to KAN-3 already exist). The check words keep the SHOP names.

**SHOP-1** (Story) · *Raise the bulk discount threshold to 150*

> Finance wants the bulk discount to start at a cart total of 150 instead of 100, from 1 February 2027. The rule lives in `discount()` in `web/src/price.ts`. The discount stays at 10. The rule is written up on the Confluence page "Pricing rules".
>
> Acceptance: a cart of 120 gets no discount; a cart of 150 gets 10.
>
> Check word: SHOP1-ALDER

After creating it, make these four changes, **saving after each one**. They become the change history.

1. Change the summary to *Raise the bulk discount threshold to 150 for wholesale accounts*.
2. Change the priority to High.
3. In the description, change "1 February 2027" to "1 March 2027", and the check word to `SHOP1-BIRCH`.
4. Move the status to In Progress.

**SHOP-2** (Bug) · *Cart total is doubled*

> Adding one tin to an empty cart reports a total of 2. `cartTotal()` calls `total()` in `web/src/price.ts`, which multiplies the sum by 2. The total should be the sum of the line quantities.
>
> Check word: SHOP2-HAZEL

Comments, in this order:

1. **You:** "Reproduced on staging with SKU TEA-OOLONG-50. Check word: SHOP2-C1-WREN"
2. **Robin Tester** (signed in as Robin): "@*your name* is the doubling intended for the wholesale tins? Check word: SHOP2-C2-LARK". Use a real @mention; it shows how mentions come back.
3. **You:** "No, it is left over from the tin-of-two promotion. Fix it in total(). Check word: SHOP2-C3-KITE". Then edit this comment and add " (confirmed with finance)" to its end.

**SHOP-3** (Task) · *Removing an item must delete the line*

> `DELETE /cart/:sku` returns 204 but nothing is removed. The handler is in `web/src/app.ts`. Check word: SHOP3-ROWAN. The cart background notes follow.

Below that, paste the whole of [seed/jira-long-description.txt](seed/jira-long-description.txt): 90 numbered paragraphs, about 13,000 characters, ending with `LONG-ISSUE-END-OSPREY`.

**SHOP-4** (Task) · *Retire the winter blend SKUs*

> Remove TEA-WINTER-01 to TEA-WINTER-04 from the catalogue after 31 January. Check word: SHOP4-ASPEN

**SHOP-5** (Story) · *Show prices in the buyer's currency*

> Prices in the cart are shown in the buyer's currency and rounded to two places at the end only. Check word: SHOP5-LINDEN

**VEND-1** (Task) · *Negotiate oolong supplier terms*

> Agree a twelve-month price for TEA-OOLONG-50 with the supplier. Check word: VEND1-SPRUCE

### Confluence

Create a space **Brightleaf Shop**, key `BSHOP`, with the default permissions so that Robin Tester can view it.

**Pricing rules**. Publish it three times, so it has versions 1, 2 and 3. When you publish, type the "what changed" note given for each version.

- **Version 1:**
  > **Bulk discount**
  > Carts with a total over 100 get a discount of 10. Implemented in discount() in web/src/price.ts.
  >
  > **Rounding**
  > Round to two places at the end only.
  >
  > Check word: PRICING-V1-ALDER
- **Version 2** (note: "threshold raised"):
  - change "over 100" to "of 150 or more";
  - change the check word to `PRICING-V2-BIRCH`.
- **Version 3** (note: "wholesale section"):
  - add a heading **Wholesale** with the text "Tins of twelve count as one line.";
  - change the check word to `PRICING-V3-CEDAR`.
- Finally, select the word "Rounding" and add an **inline comment**: "INLINE-COMMENT-MUST-NOT-APPEAR".

**Cart service design**

> Intro: "How the Brightleaf cart service works. Check word: CARTDESIGN-FIR"
>
> An **Info panel**: "Carts never store prices."
>
> A **table**:
>
> | Endpoint | Method | Handler |
> |---|---|---|
> | /cart | POST | addToCart |
> | /cart/:sku | DELETE | none yet |
>
> A **code block** (language TypeScript):
>
> ```ts
> export function addToCart(cart: { sku: string; n: number }[], sku: string) { cart.push({ sku, n: 1 }); return cartTotal(cart); }
> ```
>
> A heading **Background notes**, then paste the whole of [seed/confluence-long-appendix.txt](seed/confluence-long-appendix.txt): 300 numbered paragraphs, about 43,000 characters, ending with `LONG-PAGE-END-PEREGRINE`.

**Cart API: remove item**. Make it a **child** of *Cart service design*.

> DELETE /cart/:sku must remove the line. Tracked in SHOP-3. Check word: CARTAPI-ELM

Then add the following:
- a **footer comment**: "COMMENT-MUST-NOT-APPEAR";
- an **attachment**: the file [seed/attachment-must-not-appear.txt](seed/attachment-must-not-appear.txt).

**Supplier terms**

> Oolong prices are agreed per twelve months; see VEND-1. Check word: SUPPLIER-OAK

**Holiday promo 2026**

> Ten percent off gift tins from 1 to 24 December. Check word: PROMO-YEW

**Then tell me.** I start the sign-in, and the browser shows Atlassian's consent page. Sign in there **as Robin Tester** (a private window is easiest) and check that the page asks only to read and search Jira and Confluence. I then read everything, check it against this page, and test token renewal. The access token expires during this step, so it takes about an hour or more.

## Round 2: changes (for change detection)

Do this only when I ask, after the first sync.

1. **Pricing rules.** Publish version 4: change the check word to `PRICING-V4-DOGWOOD`, with the note "v4".
2. **SHOP-2.** Add a comment: "Fixed in total(). Check word: SHOP2-C4-TERN". Also edit comment 1 and add " on 22 December" to its end.
3. **SHOP-1.** Move it to Done.
4. **New issue SHOP-6** (Story) · *Warn on retired blends in the cart*: "A cart holding a retired blend warns the buyer before checkout. Check word: SHOP6-WILLOW"
5. **New page** *Cafe invoicing* in BSHOP: "Cafe accounts are invoiced monthly. Check word: CAFE-MAPLE"
6. **Rename** *Cart API: remove item* to *Cart API: remove a line*. Change nothing else.
7. **Move SHOP-5 to the VEND project.** Its key changes; the issue stays the same.

## Round 3: loss of access and deletion

Do this only when I ask. Make the changes as admin; the spike stays signed in as Robin Tester.

1. **Delete SHOP-4** (Jira deletes for good).
2. **Move *Holiday promo 2026* to the trash.**
3. **Restrict *Supplier terms*** so that only you can view it.
4. **Remove Robin Tester from the VEND project.** Robin then loses access to VEND-1, and to SHOP-5, which is now in VEND.

After I sync, I'll ask for these two:

5. **Purge** *Holiday promo 2026* from the space's trash.
6. As Robin Tester: profile → Account settings → Connected apps. **Remove access** for "Contexus". I then check that renewal fails cleanly.

## Afterwards

The day after round 3, write down the credit meter again. Meters can update late.

I then revoke the tokens and delete the spike folder, along with all the content it read. Delete the test site whenever you like.
