# lnwshop_tampermokey_scripts

Tampermonkey userscripts that extend the LnwShop admin panel at
`a.lnwstore.com/arduino4`. Most of them work by embedding a page from the
[management console](https://console.genlogic.co.th) in an iframe and passing
data across with `postMessage`, so the console owns the logic and the userscript
only bridges it into LnwShop's DOM.

## Scripts

| Script | Runs on | What it does |
| --- | --- | --- |
| [`embeded_receipt_info_filler.user.js`](embeded_receipt_info_filler.user.js) | `/arduino4/order/info/*` | Embeds the console's receipt filler in the contact popup, for both the receipt form (ข้อมูลใบเสร็จ) and the recipient form (ข้อมูลผู้รับ): search a company, or paste what the customer typed in chat. It fills the name, address, e-mail and phone (and on the receipt form สถานะ, ประเภทเลขที่, tax ID and branch), then selects the matching postcode/subdistrict row — see below. `window.__ctpFill(param)` runs the fill from DevTools. |
| [`embeded_quote.user.js`](embeded_quote.user.js) | `/arduino4/order/info/*` | Embeds the console below the order in embedded mode — quote generator first, with a dropdown to the tax invoice and delivery note — and hands whichever page is open the order data from LnwShop's page state on request. |
| [`embeded_price_calculator.user.js`](embeded_price_calculator.user.js) | `/*/inventory/product/*` | Floating, draggable pricing calculator panel on the product page. Its "ตั้งราคา →" link opens the price setter (`#/embeded/price-set`) in the same panel: one base price in, every channel tab filled by the align rules — see below. |
| [`order_value_summary.user.js`](order_value_summary.user.js) | `/arduino4/order/*` | Sums the amount column on the order list and appends the total to the page heading. |
| [`bill.user.js`](bill.user.js) | `/arduino4/order/info/*` | Bill / receipt generation with XLSX export. |

## Install

Open each raw URL in a browser with Tampermonkey installed — it intercepts any
URL ending in `.user.js` and shows its install screen.

```
https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/embeded_receipt_info_filler.user.js
https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/embeded_quote.user.js
https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/embeded_price_calculator.user.js
https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/order_value_summary.user.js
https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/bill.user.js
```

Installing over an existing copy updates it rather than duplicating, because
Tampermonkey identifies a script by `@name` + `@namespace`.

**The embedded pages are behind the console's auth guard, and an iframe has
its own sign-in.** Browsers partition a framed site's storage by the top-level
site, so being signed in to `console.genlogic.co.th` in a tab does not sign in
the iframes on LnwShop. Sign in inside an iframe once; it returns to the page
it was opened on.

## Updating

Every script carries `@downloadURL` and `@updateURL` pointing at its own raw
URL, so an installed copy updates itself from `master`.

> **Bump `@version` in the same commit as any code change.**
> Tampermonkey applies an update only when the remote `@version` is *strictly
> higher* than the installed one. Push a fix without bumping it and nothing
> happens — no error, no update, no hint. That is indistinguishable from a
> broken URL and is the easiest way to waste an afternoon on this repo.

Versions are per-script and drift apart as each one is fixed, so check the
`@version` line in the file you edited rather than assuming a shared baseline.

Timing: Tampermonkey checks for updates once a day by default (adjustable in the
dashboard, which also has a manual *Check for userscript updates*), and
`raw.githubusercontent.com` sends `Cache-Control: max-age=300` — so a push can
take a few minutes to become visible even to a forced check.

## How the embeds talk to the console

The iframe and the host page are different origins, so they use `postMessage`
with an explicit target origin. The host drives a handshake on an interval,
because there is no reliable cross-origin "iframe is ready" event:

```
host   --> iframe   { scope, status: 200, data: "ready" }    every 1s
iframe --> host     { scope, action: "...", param: {...} }   when the user picks something
```

Only `https://a.lnwstore.com` can frame the console: CloudFront sends
`frame-ancestors` on it (GLP-131), so a script matched on any other site gets a
broken-page icon in its iframe.

Both ends check `event.origin` before trusting a message, and the handshake
keeps running so the link re-establishes if the iframe reloads. On the console side
the check is `LNWSHOP_ORIGIN` in `shared/config/lnwshop.ts`. The price calculator and
price setter pages had no check until GLP-272; since then they also post only to that
origin. The quote, tax invoice and delivery
note pages had none until GLP-131; they share `shared/lnwshop-order-host.ts`, which also
checks `event.source`. Since GLP-279 (script 1.7.1), the price pages also check `event.source`, because a
check on origin alone lets any window on that origin through. The console accepts only
`window.parent` (`pages/embeded/pages/price-host.ts`), and the script accepts only its own
iframe's `contentWindow`.

Console-side counterparts live in the `management-console` repo:

| Userscript | Console route | Component |
| --- | --- | --- |
| receipt info filler | `#/embeded/ctp-finder` | `pages/embeded/pages/receipt-info-filler` |
| price calculator | `#/embeded/price-cal` | `pages/embeded/pages/price-cal-filler` |
| price setter (same iframe, same scope) | `#/embeded/price-set` | `pages/embeded/pages/price-set-filler`, rules in `shared/config/channel-price-rules.ts` |
| quote | `#/secure/billings/quote-generator?embeded=true` | `pages/quote-generator`, plus `pages/tax-invoice` and `pages/temp-delivery-note` via the dropdown |

A `postMessage` payload shape is a contract across two repos with no shared
type — change one side and you must change the other.

### Receipt info filler (`embeded_receipt_info_filler.user.js` ≥ 1.5.0)

The script frames the console page into LnwShop's contact popup on both of its
forms: the receipt form (ข้อมูลใบเสร็จ) and the recipient form (ข้อมูลผู้รับ).
The page has two modes: the company search, and a box to paste what a
customer typed in chat. Either ends in one message:

```
host   --> iframe   { scope, status: 200, data: "ready", protocol: 3, form }   every 1s
iframe --> host     { scope: "receipt-info-filler", action: "ctp-selected", param }
iframe --> host     { scope: "receipt-info-filler", action: "resize", param: { height } }
```

`form` is `"receipt"`, `"recipient"`, or `null` while no form is open. `param`
is `ReceiptFillPayload` in the console's
`pages/embeded/pages/receipt-info-filler/receipt-fill-payload.ts`:
`personType` (`company` | `personal`), `idType` (`tax_id` | `passport` |
`none`), `companyName`, `taxId`, `branchId`, `addrSegment` (`houseNo`,
`addrLine`, `subDistrict`, `district`, `province`, `postcode`), and
optionally `email` and `phone`.

- No `personType` means a company, and no `idType` means `tax_id`: that is
  what consoles older than 1.3.0's counterpart send.
- **An empty value is never written** (1.5.0). The field keeps what LnwShop
  already has, and with no postcode the area is left alone too.
- Receipt form: the script sets สถานะ and ประเภทเลขที่, then waits for the form
  to follow. LnwShop renders the branch field only for นิติบุคคล with tax_id,
  and ไม่ระบุ (`idType: "none"`) hides the ID field. The receipt form is told
  apart by its สถานะ radio.
- Recipient form (≥ 1.4.0): no สถานะ or tax ID. The house number and address
  line go into its one ที่อยู่ textarea, the phone into เบอร์โทรศัพท์ (and
  เบอร์มือถือ when it is a mobile). LnwShop's own address helper sits above it
  in a separate box and is left alone. The console uses no registry here: the
  delivery address is the customer's, not the company's registered one.
- `resize` sizes the iframe to the page (clamped to 120–900 px). The page
  answers only `https://a.lnwstore.com` and posts to that origin alone.
- The paste mode will not fill through a script below protocol 3 and says to
  update it instead: ≤ 1.2.0 files everyone as a company, 1.3.x fills
  LnwShop's address helper on the recipient form, 1.4.x cannot say which form
  is open and clears fields with empty values.
- After filling, no field keeps the focus: the postcode is a number input, and
  a mouse-wheel scroll would change it (1.3.1).

Nothing is saved: the person checks the form and presses บันทึก.

### Price setter (`embeded_price_calculator.user.js` ≥ 1.5.0)

The price-set page sends `{ scope, action: "apply-prices", id, param: { pid, base, channels } }`
and the userscript fills LnwShop's product form **without pressing บันทึก** — the
person checks the form and saves. It replies `{ scope, status: "applied", id, results }`,
one `{ target, label, ok, message, dirty }` per item:

- `target` is `"base"`, a channel's instance id, or `"error"`. `"error"` means the run
  broke part-way (the rows above it were already written), the product is a parent, or
  a run was already in progress.
- `id` echoes the request's id. The page ignores an answer to a request it did not send:
  a page re-opened mid-run must not show the previous run's results. Since 1.6.0
  (GLP-272), a request that arrives while a run is in progress gets an immediate
  `"error"` answer. Before, it was dropped, and the page stayed locked. The page also
  unlocks itself if no answer comes within 2 minutes.
- `dirty` (1.6.0) is set on every ✗ row. `false` means the row did not touch the form,
  or touched it and put the box back as it was. `true` means the form was left changed
  and could not be put back. The page then says not to save, but to reload LnwShop and
  start again. A ✗ row of an older script has no `dirty`, so the page says the form may
  have been partly changed.
- Each channel carries `viaMain`, a copy of the crawler's `RULES` flag in
  `channel-price-rules.ts`. It is `true` for General4 and Lazada genlogic, `false` for the
  rest.

The calculator and the price-set page open each other by in-frame links, so the iframe
`load` handshake never fires for the page you land on. Each page therefore sends
`{ scope, status: "request" }` every second when it opens, until the host answers with
`send_data` (GLP-262). Each page also sends `{ scope, status: "resize", height }` to fit the
iframe to itself, so neither page is left at the other's height.

Since 1.7.0 (GLP-275), `send_data` also carries `version`, the script's own `@version`, read
through `GM_info`, which Tampermonkey provides even with `@grant none`. Both pages compare
it with `MIN_PRICE_USERSCRIPT` in the console's
`pages/embeded/pages/price-cal-filler/userscript-version.ts`. When the script is older, or
sends no version (≤ 1.6.0), they show a bar telling the person to update it in
Tampermonkey. The check is against a minimum, not an exact match, because the script ships
on push and the console deploys separately. It only warns, and blocks nothing. When the
console starts needing something new from the script, raise the minimum: push that script
version first, then deploy the console. Otherwise every machine shows the warning while
there is nothing to update to.

How a channel is filled mirrors `lnw-crawler-v2`'s `price_dom.ts` / `price_tabs.ts`,
the code that repriced the whole catalogue:

- A tab is found by the `.../channel/<boxKey>` link inside its price box, never by
  shop name or shop id — the box identifies itself.
- A shop tab set to "ใช้ราคาขายเหมือน X หลัก" (Shopee General4 → Shopee หลัก, Lazada
  genlogic → Lazada หลัก) is written **at the main tab** when its `viaMain` is true. It
  is then re-read to confirm it still follows and shows the new price. If another shop
  tab follows the same main tab, the item is refused with a message, because that
  shop's price would move too.
- A shop tab whose `viaMain` is false is written **at its own tab**, even when it follows
  a main tab, and so stops following it (1.6.0). The crawler does the same. These items
  go first, so a new product whose shop tabs all follow Lazada หลัก no longer has both
  Lazada items refused. A request without `viaMain` (an older console) is routed as in
  1.5.x.
- A label that names a main tab no tab has (`… หลัก` with no matching title) refuses the
  item and touches nothing (1.6.0). The crawler stops with `MAIN_TAB_NOT_FOUND` here.
  Before, the item was written at the shop tab, which then quietly stopped following.
- A ✗ item puts its box back: the switch, mode, unit and amount, or the base price's
  value. A failure after writing the main tab puts the main tab back (1.6.0). If the box
  cannot be put back, `dirty: true` says so.
- `kind: "sync"` (LINE Shopping) flips the switch back to "ใช้ราคาขายเหมือน LnwShop",
  then checks the tab shows the planned base price.
- The base price (`base`) is written only when "ลดราคาสินค้า" is off. With a discount on,
  the editable field is ราคาขาย before the discount (`price_old`), while `base` is the net
  price after it (`pdata.props.price`): pid 3 is ราคาขาย 480, ลดเหลือ 220. Writing there
  leaves the net unchanged, so the item is refused and the person edits the form
  (GLP-263, 1.4.1). The crawler never writes the base price, so this part has no
  counterpart in `price_dom.ts`.
- Every write, including the base price, waits for `.finaltotal` to show the price
  before it counts as done.
- LnwShop renders one channel tab's price box at a time, so a tab has to be opened to
  read or write it. After a click the script waits until the tab is `selected`, the
  visible area belongs to that tab's channel, and the box differs from the previous
  one (up to 1.5 s; it takes 13–64 ms). Then it waits for the box to settle. Reading
  right after `click()` still returns the previous tab's box, which wrote values into
  the wrong tab in the first test. A tab that is already open is not clicked again.
- **Parent products** (`props.has_sub = 1`, e.g. pid 1365) have no price fields on their
  own page. The base box says to set the price on each variant, and no channel tab has a
  box. Prices are set on each variant's page (`…/product/1365/1366/`), which works like a
  normal product. Since 1.5.1 (GLP-271) the script refuses at once on a parent page, with
  a single `target: "error"` row, and touches nothing.
- **A request for another product** is refused the same way (1.7.1, GLP-279) when its
  `pid` is not `vm.pdata.id`. The price-set page plans from pdata it received earlier, and
  the page may have moved to another product since, for example from a parent to a
  variant without reopening the calculator.
- **LINE Shopping is sent as a check** (console GLP-279) whenever anything else is written,
  even when its price does not change. pdata holds the price a tab shows, not whether the
  tab follows the base or carries its own equal price. A `kind: "sync"` item then switches
  the tab back to following the base if it was set apart. The crawler also opens that
  tab every time. The script needs no change for this.
- Results show no em dash (1.7.1).

Since 1.5.0 (GLP-269; pid 91, 7 items: 17.1 s → 2.5 s):

- **One pass over the tabs.** Each tab is opened once and recorded: channel, box key,
  the main tab it follows, net. TikTok and LINE boxes are keyed by channel name
  (`tiktok_shop`, `line_shopping`), not by instance id. If two tabs show the same box,
  one was read before Vue switched. Both are marked unreadable, and a job that depends
  on them is refused.
- **Route from the live form.** The decision to write at the tab or at its main tab is
  made from the box just opened, not from the recorded pass. After every write attempt,
  even a refused one, the tab's real mode is recorded again, so the follower check stays
  correct. Jobs that write through a main tab run last, as the form shows them, not by a
  fixed instance id.
- **No fixed sleeps.** Every step waits for the condition it needs. Selects and inputs
  are looked up again after each change, because Vue can redraw the box.
- **Final check.** After all writes, every ✓ row is read again: its price, and its mode
  (its own price, following the main tab, or same as base). The base price is read
  again too. A row that a later write moved turns ✗ with what the form actually shows.

`window.__lnwPriceSetter` (`applyPrices(request)`, `mapTabs()`, `readBox()`, `channelTabs()`) is exposed for DevTools / tests.

### Embedded mode

Framing a full console page (anything under `#/secure/`) with `embeded=true`
in the URL swaps the console's side menu for a slim bar with a page dropdown.
The dropdown lists the pages marked `showInEmbeded` in the console's
`src/app/app-navigation.ts` — the ones built to load lnwshop data. The flag is
read once when the frame loads, so in-frame navigation keeps the mode. The
`#/embeded/*` routes are chrome-less widgets already and don't need it.

## Notes

- `bill.user.js` is a **minified webpack bundle**. Its source is not in this
  repo, so it can only be replaced wholesale, not edited here.
- `embeded_quote.user.js` reads LnwShop's page-global `vm.odata` to get the
  order. That is LnwShop's internal state, not a public API, and can break
  without warning.
- Selectors and match patterns are pinned to LnwShop's current markup and to the
  `arduino4` store slug. LnwShop redesigns without notice — when a script stops
  working, suspect the DOM before the logic.
- Formatting follows `.editorconfig` (4-space indent).
