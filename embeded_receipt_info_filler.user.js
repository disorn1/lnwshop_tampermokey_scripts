// ==UserScript==
// @name         Embeded receipt info filler
// @namespace    http://tampermonkey.net/
// @version      1.5.1
// @description  Embed receipt info filler in Lnwshop order page.
// @author       You
// @match        https://a.lnwstore.com/arduino4/order/info/*
// @icon         data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/embeded_receipt_info_filler.user.js
// @updateURL    https://raw.githubusercontent.com/disorn1/lnwshop_tampermokey_scripts/master/embeded_receipt_info_filler.user.js
// ==/UserScript==

// Tampermonkey applies an update only when @version is STRICTLY higher than
// the installed one. Bump it in the same commit as any code change, or the
// push silently does nothing.

(function () {
    "use strict";

    const SCOPE = "receipt-info-filler";
    // Sent with "ready" so the console knows which payload this script reads.
    // 2 (1.3.0): personType / idType / email / phone.
    // 3 (1.5.0): "ready" also names the open form; empty values are skipped,
    //   never written; idType "passport".
    // The console's paste mode refuses to fill through anything older than 3.
    const PROTOCOL = 3;
    const EMBEDED_URL = "https://console.genlogic.co.th/#/embeded/ctp-finder";
    const EMBEDED_ORIGIN = new URL(EMBEDED_URL).origin;
    const DEBUG = false;

    const log = (...args) => DEBUG && console.log("[ctp-filler]", ...args);
    const warn = (...args) => console.warn("[ctp-filler]", ...args);

    // ---------------------------------------------------------------- helpers

    // Polls until fn() returns something truthy, or the deadline passes.
    // Everything here is driven by Lnwshop's own async lookups, so there is no
    // fixed delay that is both safe and fast - poll instead.
    const waitFor = (fn, { timeout = 6000, interval = 100 } = {}) =>
        new Promise((resolve) => {
            const started = Date.now();
            const tick = () => {
                let value = null;
                try {
                    value = fn();
                } catch (e) {
                    /* keep polling */
                }
                if (value) return resolve(value);
                if (Date.now() - started >= timeout) return resolve(null);
                setTimeout(tick, interval);
            };
            tick();
        });

    // keyCode/which are readonly and ignored by the KeyboardEvent init dict,
    // so define them on the instance. Legacy handlers read e.which.
    const dispatchKey = (el, type, ch = "0") => {
        const code = ch.charCodeAt(0);
        const ev = new KeyboardEvent(type, {
            bubbles: true,
            cancelable: true,
            key: ch,
            code: /\d/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`,
        });
        Object.defineProperty(ev, "keyCode", { get: () => code });
        Object.defineProperty(ev, "which", { get: () => code });
        el.dispatchEvent(ev);
    };

    // Writes through the native prototype setter, then fires the full event
    // spread - we cannot know whether the page listens on input, change or
    // keyup, and firing all three is harmless.
    const setValue = (el, value, { blur = true } = {}) => {
        if (!el) return false;
        const text = value == null ? "" : String(value);
        const setter = Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(el),
            "value"
        )?.set;

        el.focus();
        dispatchKey(el, "keydown");
        if (setter) setter.call(el, text);
        else el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        dispatchKey(el, "keyup");
        el.dispatchEvent(new Event("change", { bubbles: true }));
        if (blur) el.dispatchEvent(new Event("blur", { bubbles: true }));
        return true;
    };

    // Types character by character. A single bulk assignment is invisible to
    // widgets that debounce per keystroke or only react once the field reaches
    // a given length - which is exactly how postcode lookups are usually built.
    const typeValue = (el, value) => {
        if (!el) return false;
        const text = value == null ? "" : String(value);
        const setter = Object.getOwnPropertyDescriptor(
            Object.getPrototypeOf(el),
            "value"
        )?.set;
        const write = (v) => (setter ? setter.call(el, v) : (el.value = v));

        el.focus();
        write("");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        for (const ch of text) {
            dispatchKey(el, "keydown", ch);
            write(el.value + ch);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            dispatchKey(el, "keyup", ch);
        }
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
    };

    // The console strips administrative prefixes before sending; Lnwshop may
    // or may not render them. Normalising both sides makes the comparison
    // independent of which convention either end uses.
    const PREFIXES = /^(แขวง|ตำบล|ต\.|เขต|อำเภอ|อ\.|จังหวัด|จ\.)\s*/;
    const norm = (input) => {
        let text = (input == null ? "" : String(input))
            .replace(/ /g, " ")
            .trim();
        while (PREFIXES.test(text)) text = text.replace(PREFIXES, "").trim();
        text = text.replace(/\s+/g, "");
        if (/^(กรุงเทพ|กรุงเทพฯ|กทม\.?|กรุงเทพมหานคร)$/.test(text)) {
            return "กรุงเทพมหานคร";
        }
        return text;
    };

    // ------------------------------------------------------------ form fields

    // The popup's edit step holds one of two forms (checked 2026-11-23):
    // - receipt (ข้อมูลใบเสร็จ): สถานะ, ประเภทเลขที่, tax ID, branch, name,
    //   house number + address line, postcode, e-mail, telephone;
    // - recipient (ข้อมูลผู้รับ): e-mail, mobile, name, ONE address
    //   textarea, postcode, telephone*. LnwShop's address helper sits above
    //   it in a contact-box of its own, so take the box with the name row.
    const getContactBox = () =>
        [
            ...document.querySelectorAll("#lnw-contact-popup .step-edit .contact-box"),
        ].find((box) => box.querySelector(".row-name")) ?? null;

    // By the สถานะ radio, which the receipt form always shows: the tax-ID row
    // can come and go with ประเภทเลขที่.
    const isRecipientForm = (box) =>
        !box.querySelector('input[name="corporate_flag"]');

    // Reported with "ready": the console skips the registry on the
    // recipient form, where the delivery address is the customer's own.
    const openForm = () => {
        const box = getContactBox();
        return box ? (isRecipientForm(box) ? "recipient" : "receipt") : null;
    };

    // "สถานะ" (LnwShop's form since 2026-11) and "ประเภทเลขที่" decide which
    // fields exist. Checked on the live form 2026-11-12:
    // - corporate_flag 1 = นิติบุคคล, 0 = บุคคลธรรมดา; the form opens on 0.
    // - id type tax_id / passport / none; none hides the ID field.
    // - The branch field (.col-branch_id) exists only for นิติบุคคล with
    //   tax_id. Switching สถานะ keeps the id type.
    // So set both, then wait for the form to show what this pair implies.
    const selectPersonAndIdType = async (isCompany, idType) => {
        const box = getContactBox();
        const radio = box?.querySelector(
            `input[name="corporate_flag"][value="${isCompany ? 1 : 0}"]`
        );
        const select = box?.querySelector(".col-id_type select");
        if (!radio || !select) {
            warn("สถานะ / ประเภทเลขที่ not found - markup changed again");
            return;
        }
        // The radio itself is hidden; the label is what a person clicks.
        if (!radio.checked) (radio.closest("label") ?? radio).click();
        if (select.value !== idType) {
            select.value = idType;
            select.dispatchEvent(new Event("change", { bubbles: true }));
        }
        const settled = await waitFor(
            () => {
                const now = getContactBox();
                return (
                    now &&
                    !!now.querySelector(".col-branch_id input") ===
                        (isCompany && idType === "tax_id") &&
                    !!now.querySelector(".col-tax_id input") === (idType !== "none")
                );
            },
            { timeout: 3000 }
        );
        if (!settled) warn("form did not follow สถานะ / ประเภทเลขที่");
    };

    // Class-aware and scoped. The previous XPaths used @class='input_field',
    // which is whole-attribute equality - it misses class="input_field foo",
    // and this form really does carry multi-class inputs
    // (e.g. class="input_zipcode input_field").
    const setSimpleFields = (box, ctp) => {
        const seg = ctp.addrSegment ?? {};

        // There are three div.row.row-address blocks: the บุคคลธรรมดา /
        // นิติบุคคล radios, the house number, and the address textarea.
        // Rather than trusting document order, pick them by what they
        // contain - and skip the radios, which are inputs too.
        const addressRows = [...box.querySelectorAll(".row-address")];
        const houseNoInput =
            addressRows
                .map((r) =>
                    r.querySelector(
                        'input:not([type="radio"]):not([type="checkbox"])'
                    )
                )
                .find((el) => el) ?? null;
        const addrTextarea =
            addressRows
                .map((r) => r.querySelector("textarea"))
                .find((el) => el) ?? null;

        const targets = [
            // ไม่ระบุ hides the ID field; there is nothing to fill.
            ctp.idType !== "none" && ["taxId", box.querySelector(".col-tax_id input"), ctp.taxId],
            ctp.personType === "company" && [
                "branchId",
                box.querySelector(".col-branch_id input"),
                ctp.branchId,
            ],
            ["companyName", box.querySelector(".row-name input"), ctp.companyName],
            ["houseNo", houseNoInput, seg.houseNo],
            ["addrLine", addrTextarea, seg.addrLine],
            // Sent only by the pasted-text filler, and only when the customer
            // gave one; applyTargets skips the empty ones.
            ["email", box.querySelector(".col-email input"), ctp.email],
            ["phone", box.querySelector(".col-telephone input"), ctp.phone],
        ];
        applyTargets(targets);
    };

    // The recipient form: no สถานะ or tax ID, and one textarea for the
    // house number and the address line.
    const setRecipientFields = (box, ctp) => {
        const seg = ctp.addrSegment ?? {};
        // E-mail and mobile carry no class of their own; find them by label.
        const byLabel = (text) =>
            [...box.querySelectorAll(".row")]
                .find((row) => row.querySelector("label")?.textContent.trim() === text)
                ?.querySelector("input") ?? null;
        const isMobile = /^0[689]\d{8}$/.test(ctp.phone ?? "");
        applyTargets([
            ["name", box.querySelector(".row-name input"), ctp.companyName],
            [
                "address",
                box.querySelector(".row-address textarea"),
                [seg.houseNo, seg.addrLine].filter(Boolean).join(" "),
            ],
            ["email", byLabel("อีเมล"), ctp.email],
            // เบอร์โทรศัพท์ is required here; the mobile, for SMS, only
            // when the number is one.
            ["telephone", box.querySelector(".row-telephone input"), ctp.phone],
            isMobile && ["mobile", byLabel("เบอร์มือถือ"), ctp.phone],
        ]);
    };

    // An empty value is skipped, never written: LnwShop's form may already
    // hold the field (from the shipping address, say), and clearing it would
    // leave a half-blank address beside the old postcode.
    const applyTargets = (targets) => {
        for (const [key, el, value] of targets.filter(Boolean)) {
            if (value == null || value === "") {
                continue;
            }
            if (!el) {
                warn("field not found:", key);
                continue;
            }
            setValue(el, value);
            log("set", key, "=", value);
        }
    };

    // ------------------------------------------------------ choices matching

    // Compares each part with its own column only (checked 2026-12-03: the
    // cells are .cell-province / .cell-district / .cell-subdistrict). Matching
    // in any column took the first row of the district whenever a subdistrict
    // shares its district's name: แขวงห้วยขวาง เขตห้วยขวาง became แขวงบางกะปิ.
    const pickChoiceRow = (table, seg) => {
        const want = {
            sub: norm(seg.subDistrict),
            district: norm(seg.district),
            province: norm(seg.province),
        };
        log("matching rows against", want);
        // The subdistrict must match. Every row for a given postcode tends to
        // share a district and province, so without it any pick would be an
        // arbitrary sibling subdistrict.
        if (!want.sub) return null;

        let best = null;
        let bestScore = -1;

        for (const tr of table.querySelectorAll("tr")) {
            const cell = (part) =>
                norm(tr.querySelector(`td.cell-${part}`)?.textContent);
            // Also drops the header row, whose cells carry the same classes.
            if (cell("subdistrict") !== want.sub) continue;

            let score = 0;
            if (want.district && cell("district") === want.district) score += 2;
            if (want.province && cell("province") === want.province) score += 1;

            if (score > bestScore) {
                bestScore = score;
                best = tr;
            }
        }
        return best;
    };

    // Prints what the widget actually looks like right now. Called on every
    // failure path so a broken run explains itself instead of needing a
    // second round-trip.
    const dumpPicker = (picker) =>
        console.log(
            "[ctp-filler] subdistrict-box contents:\n" +
                picker.outerHTML
                    .replace(/<option[^>]*>[\s\S]*?<\/option>/g, "")
                    .slice(0, 4000)
        );

    const fillAddressPicker = async (box, seg) => {
        // No postcode, no area to pick: leave LnwShop's as it is.
        if (!seg.postcode) {
            return;
        }
        const picker = box.querySelector(".subdistrict-box");
        if (!picker) {
            warn("subdistrict-box not found - markup changed again");
            return;
        }

        // Scoped to the fill it is reporting on, so raising the waitFor
        // timeout below cannot leave the interesting window unobserved.
        let obs = null;
        if (DEBUG) {
            obs = new MutationObserver((muts) => {
                for (const m of muts)
                    for (const n of m.addedNodes)
                        if (n.nodeType === 1)
                            log("picker gained", n.tagName + "." + n.className);
            });
            obs.observe(picker, { childList: true, subtree: true });
        }

        try {
            const zip = picker.querySelector(
                ".col-zipcode input, input.input_zipcode"
            );
            if (!zip) {
                warn("zipcode input not found");
                dumpPicker(picker);
                return;
            }
            if (seg.postcode) {
                typeValue(zip, seg.postcode);
                log("typed postcode =", seg.postcode);
            }

            // Lnwshop builds table.subdistrict_choices in response to the
            // postcode, so it does not exist until now. Wait for it to carry
            // real rows - an empty shell can be inserted before the data
            // arrives.
            const table = await waitFor(
                () => {
                    const t =
                        picker.querySelector("table.subdistrict_choices") ??
                        box.querySelector("table.subdistrict_choices");
                    return t && t.querySelector("td") ? t : null;
                },
                { timeout: 8000 }
            );

            if (!table) {
                warn(
                    "subdistrict_choices never appeared after entering the postcode"
                );
                dumpPicker(picker);
                return;
            }

            const row = pickChoiceRow(table, seg);
            if (!row) {
                warn(
                    "no row matched",
                    {
                        subDistrict: seg.subDistrict,
                        district: seg.district,
                        province: seg.province,
                    },
                    [...table.querySelectorAll("tr")].map((tr) =>
                        [...tr.cells].map((c) => c.textContent.trim())
                    )
                );
                return;
            }

            // Click the cell, not the row: the handler is normally delegated
            // to the td, and a td click bubbles to any tr handler anyway.
            (row.querySelector("td") ?? row).click();
            log(
                "selected",
                [...row.cells].map((c) => c.textContent.trim()).join(" / ")
            );
        } finally {
            obs?.disconnect();
        }
    };

    // ------------------------------------------------------------------- fill

    const fillInput = async (param) => {
        const form = getContactBox();
        if (!form) {
            warn("contact-box not found");
            return;
        }
        // A console older than this script sends neither field: it only knew
        // companies with a tax ID.
        const ctp = { personType: "company", idType: "tax_id", ...param };
        log("filling", ctp);
        const recipient = isRecipientForm(form);
        if (!recipient) {
            // Before any other field: the switch re-renders the tax-id row.
            await selectPersonAndIdType(ctp.personType === "company", ctp.idType);
        }
        const box = getContactBox();
        if (!box) {
            warn("contact-box gone after the สถานะ switch");
            return;
        }
        try {
            (recipient ? setRecipientFields : setSimpleFields)(box, ctp);
            await fillAddressPicker(box, ctp.addrSegment ?? {});
        } finally {
            blurForm();
        }
    };

    // Filling focuses each field in turn and ends in the postcode, a
    // type="number" input: left focused, a mouse-wheel scroll over the popup
    // changes the postcode. Only after the subdistrict row is picked - the
    // postcode widget may react to losing focus.
    const blurForm = () => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && getContactBox()?.contains(active)) {
            active.blur();
        }
    };

    // DevTools / test entry point: fills the open popup without the iframe.
    window.__ctpFill = fillInput;

    // Paste-in diagnostic: dumps whatever the address widget currently is,
    // so the picker can be adjusted if Lnwshop redesigns it again.
    window.__ctpDiag = () => {
        const box = getContactBox();
        if (!box) return warn("open the contact edit popup first");
        console.table(
            [...box.querySelectorAll("input, select, textarea")].map((el) => ({
                tag: el.tagName,
                cls: el.className,
                value: el.value,
                opts: el.tagName === "SELECT" ? el.options.length : "",
            }))
        );
        console.log(
            box
                .querySelector(".subdistrict-box")
                ?.outerHTML.replace(/<option[^>]*>[\s\S]*?<\/option>/g, "")
        );
    };

    // ------------------------------------------------------------ iframe wire

    const frame = document.createElement("iframe");
    // Script-specific id - embeded_quote.user.js runs on this same page and
    // builds an iframe of its own.
    frame.setAttribute("id", "ctp-finder-frame");
    frame.setAttribute("src", EMBEDED_URL);
    frame.style.height = "250px";
    frame.style.width = "100%";

    // Mount when the popup is inserted rather than on a 1s poll: the poll left
    // the modal empty for up to a second after the user opened it, and an
    // observer collapses a whole render burst into one callback.
    const syncFrame = () => {
        const found = document.querySelector(
            "#lnw-contact-popup .step-edit .modal-body"
        );
        // Keyed on where the frame actually is, not on which node was seen
        // last - a popup that re-renders into the same node drops the frame
        // without ever changing identity. Re-prepending reloads the iframe,
        // so only move it when its parent is genuinely wrong.
        if (found && frame.parentElement !== found) {
            found.prepend(frame);
        }
        // classList, not className: whole-attribute equality fails as soon as
        // the popup body carries a second class, and would then hide the
        // frame on every pass with nothing logged.
        const display = frame.parentElement?.classList.contains("modal-body")
            ? ""
            : "none";
        if (frame.style.display !== display) {
            frame.style.display = display;
        }
    };

    new MutationObserver(syncFrame).observe(document.body, {
        childList: true,
        subtree: true,
    });
    syncFrame();

    // The page reports its content height; only the host can size the frame.
    // Clamped so a broken report can neither collapse it nor push the
    // popup's own form out of reach.
    const resizeFrame = (height) => {
        if (!Number.isFinite(height)) return;
        frame.style.height = `${Math.min(Math.max(Math.ceil(height), 120), 900)}px`;
    };

    window.addEventListener("message", (event) => {
        if (event.origin !== EMBEDED_ORIGIN || !event.data) return;
        if (event.data.scope !== SCOPE) return;
        if (event.data.action === "ctp-selected" && event.data.param) {
            fillInput(event.data.param);
        } else if (event.data.action === "resize") {
            resizeFrame(event.data.param?.height);
        }
    });

    setInterval(() => {
        // Until the iframe finishes navigating it sits on about:blank, which
        // inherits a.lnwstore.com as its origin - postMessage then throws
        // rather than deliver cross-origin. Swallow it; the next tick works.
        try {
            frame.contentWindow?.postMessage(
                {
                    scope: SCOPE,
                    status: 200,
                    data: "ready",
                    protocol: PROTOCOL,
                    form: openForm(),
                },
                EMBEDED_ORIGIN
            );
        } catch (e) {
            /* iframe not on EMBEDED_ORIGIN yet */
        }
    }, 1000);
})();
