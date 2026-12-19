import { describe, expect, it, vi } from "vitest";
import { registerServiceWorker } from "../src/register-sw";

describe("registerServiceWorker", () => {
  it("registers /sw.js for the whole origin", async () => {
    const registration = {} as ServiceWorkerRegistration;
    const register = vi.fn(() => Promise.resolve(registration));
    const container = { register } as unknown as ServiceWorkerContainer;
    await expect(registerServiceWorker(container)).resolves.toBe(registration);
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("does nothing in a browser without service workers", async () => {
    await expect(registerServiceWorker(undefined)).resolves.toBeUndefined();
  });

  it("leaves the app working when registration fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const container = {
      register: () => Promise.reject(new Error("insecure origin")),
    } as unknown as ServiceWorkerContainer;
    await expect(registerServiceWorker(container)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
