import { chromium } from "playwright";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const base = process.argv[2] ?? "http://127.0.0.1:31462";
const browser = await chromium.launch();
try {
  for (const suffix of process.argv.slice(3).length ? process.argv.slice(3) : ["regions", "groups-separated", "groups-bridged"]) {
    const die = `v4-demo-${suffix}`;
    const page = await browser.newPage({ viewport: { width: 1600, height: 980 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    const language = process.env.V4_LANG ?? "en";
    await page.addInitScript(language => {
      localStorage.setItem("mmo-chip-preferences", JSON.stringify({ version: 5, state: {
        language,
        showOperatingRegions: true, colorByOperatingRegion: true, layoutShape: "analog",
        experimentalV4: true, separateIndependentGroups: true, useOperatingPoint: false, showNodeVoltages: false,
      } }));
    }, language);
    await page.goto(`${base}/spice-sim?die=${die}`);
    const badges = page.locator("[data-region-badge]");
    try {
      await badges.first().waitFor();
      const codes = () => badges.evaluateAll(list => list.map(b => `${b.dataset.regionBadge}:${b.dataset.regionCode}`).sort().join(" "));
      const expected = suffix === "regions"
        ? "M1:2 M2:1 M3:0 M4:2 M5:1 M6:0 Q1:0 Q2:1 Q3:2 Q4:3 Q5:0 Q6:1 Q7:2 Q8:3"
        : "M1:2 M2:2";
      console.log(die, await codes());
      assert.equal(await codes(), expected);
      assert.equal(await badges.count(), suffix === "regions" ? 14 : 2);
      assert.equal(await page.locator("[data-region-legend]").count(), 1);
      assert.equal(await page.locator("[data-testid=region-notice-bar]").count(), 0);
      const card = page.locator("[data-operating-region-card]");
      await badges.first().focus();
      await card.waitFor();
      if (suffix === "regions") assert.ok((await card.innerText()).includes(language === "ru" ? "Подложка" : "Bulk"));
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "hidden" });
      await badges.first().evaluate(el => el.blur());
      await badges.last().hover();
      await card.waitFor();
      if (suffix === "regions") {
        const popup = await card.innerText();
        assert.match(popup, language === "ru" ? /B · База/ : /B · Base\b/);
        assert.doesNotMatch(popup, /Bulk|Подложка/);
      }
      await page.mouse.move(5, 5);
      await card.waitFor({ state: "hidden" });
      if (suffix === "regions") {
        const geometry = () => page.locator("[data-device-id]").evaluateAll(nodes => nodes.map(n => [n.dataset.deviceId, n.getAttribute("transform")]));
        const before = await geometry();
        const toggleBadges = async () => {
          await page.getByRole("button", { name: "Layout settings", exact: true }).click();
          await page.getByTestId("toggle-show-operating-region").click();
          await page.keyboard.press("Escape");
        };
        await toggleBadges();
        assert.equal(await badges.count(), 0);
        assert.ok(await page.locator("[data-device-id] [data-region-tone]").count() > 0);
        await toggleBadges();
        await badges.first().waitFor();
        assert.equal(await codes(), expected);
        assert.deepEqual(await geometry(), before);
        const temp = page.locator("input[placeholder='27']").first();
        await temp.fill("28");
        await page.locator('[data-region-notice-kind="stale"]').waitFor();
        assert.equal(await badges.count(), 0);
        await page.getByTestId("region-notice-action").click();
        await badges.first().waitFor();
        assert.equal(await codes(), expected);
        assert.deepEqual(await geometry(), before);
        if (process.env.V4_NATIVE === "1") {
          await page.locator('select:has(option[value="server"])').first().selectOption("server");
          await page.locator('[data-region-notice-kind="refreshOp"]').waitFor();
          await page.getByTestId("region-notice-action").click();
          await badges.first().waitFor();
          assert.equal(await codes(), expected);
          console.log("native: same regions");
        }
      } else {
        const groups = page.locator('[data-testid^="layout-diagnostics-group-"]');
        assert.equal(await groups.count(), suffix === "groups-separated" ? 3 : 2);
      }
      assert.deepEqual(errors, []);
    } catch (err) {
      console.error(errors.slice(0, 6), (await page.locator("body").innerText()).slice(0, 800));
      console.error(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes("snapshot")).map(k => {
        const s = JSON.parse(localStorage[k]);
        return [s.status, s.regions?.points?.length, s.regions?.points?.[0]?.reason, s.diagnostics?.error];
      })));
      throw err;
    } finally {
      await page.screenshot({ path: path.join(os.tmpdir(), `${die}-qa.png`) });
      await page.close();
    }
  }
} finally {
  await browser.close();
}
