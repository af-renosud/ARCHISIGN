import { test, expect } from "@playwright/test";

// Verify the real generated stylesheet without bypassing authentication or
// creating database records.
test("security toolchain upgrade preserves theme and component utilities", async ({ page }) => {
  // Force the signed-out view even when the test server runs with the E2E
  // auth bypass, so the login page (and the real stylesheet) renders.
  await page.route("**/api/auth/user", route => route.fulfill({ status: 401, json: { message: "Unauthorized" } }));
  await page.goto("/");
  await expect(page.getByText("Secure Document Signing for Architecture Professionals")).toBeVisible();
  const styles = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.className = "bg-primary text-primary-foreground rounded-md shadow-sm outline-none backdrop-blur-sm origin-[var(--radix-popover-content-transform-origin)] max-h-[var(--radix-select-content-available-height)]";
    probe.style.setProperty("--radix-popover-content-transform-origin", "12px 13px");
    probe.style.setProperty("--radix-select-content-available-height", "123px");
    document.body.append(probe);
    const read = () => {
      const css = getComputedStyle(probe);
      return {
        background: css.backgroundColor, color: css.color, radius: css.borderRadius,
        shadow: css.boxShadow, outlineStyle: css.outlineStyle,
        outlineWidth: css.outlineWidth, blur: css.backdropFilter,
        origin: css.transformOrigin, maxHeight: css.maxHeight,
      };
    };
    const light = read();
    document.documentElement.classList.add("dark");
    const dark = read();
    document.documentElement.classList.remove("dark");
    probe.remove();
    return { light, dark };
  });
  expect(styles.light.background).toBe("rgb(11, 40, 70)");
  expect(styles.light.color).toBe("rgb(255, 255, 255)");
  expect(styles.light.radius).toBe("6px");
  expect(styles.light.shadow).toContain("0px 1px 2px");
  expect(styles.light.outlineStyle).toBe("solid");
  expect(styles.light.outlineWidth).toBe("2px");
  expect(styles.light.blur).toBe("blur(4px)");
  expect(styles.light.origin).toBe("12px 13px");
  expect(styles.light.maxHeight).toBe("123px");
  expect(styles.dark.background).not.toBe(styles.light.background);
});
