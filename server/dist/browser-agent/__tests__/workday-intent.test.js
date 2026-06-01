import { describe, it, expect } from "vitest";
import { classifyFieldIntent } from "../adapters/workday.js";
import { resolveValue, resolveYesNo } from "../value-resolver.js";
import { detectPlatform } from "../adapters/platform-detect.js";
describe("Workday generic field intent classification", () => {
    it("classifies common fields semantically (URL-independent)", () => {
        expect(classifyFieldIntent("First Name")).toBe("firstName");
        expect(classifyFieldIntent("Last Name")).toBe("lastName");
        expect(classifyFieldIntent("City")).toBe("city");
        expect(classifyFieldIntent("Country / Territory Phone Code")).toBe("phoneCountryCode");
        expect(classifyFieldIntent("Phone Number")).toBe("phoneNumber");
        expect(classifyFieldIntent("How Did You Hear About Us?")).toBe("howDidYouHear");
        expect(classifyFieldIntent("State")).toBe("state");
        expect(classifyFieldIntent("Postal Code")).toBe("postalCode");
        expect(classifyFieldIntent("Address Line 1")).toBe("addressLine1");
    });
    it("classifies education and experience fields", () => {
        expect(classifyFieldIntent("School or University")).toBe("school");
        expect(classifyFieldIntent("Field of Study")).toBe("fieldOfStudy");
        expect(classifyFieldIntent("Company")).toBe("company");
        expect(classifyFieldIntent("Job Title")).toBe("jobTitle");
    });
});
describe("value resolver", () => {
    const profile = {
        firstName: "Akash",
        lastName: "Sureshkumar",
        city: "Buffalo",
        state: "New York",
        postalCode: "14214",
        addressLine1: "77 Heath St",
        phone: { number: "(716) 709-0514", countryCode: "United States of America (+1)" },
        howDidYouHear: "LinkedIn",
    };
    it("resolves flat values", () => {
        expect(resolveValue("firstName", profile)).toBe("Akash");
        expect(resolveValue("city", profile)).toBe("Buffalo");
    });
    it("resolves dotted/nested values", () => {
        expect(resolveValue("phoneNumber", profile)).toBe("(716) 709-0514");
        expect(resolveValue("phoneCountryCode", profile)).toBe("United States of America (+1)");
    });
    it("returns undefined for missing values", () => {
        expect(resolveValue("middleName", profile)).toBeUndefined();
    });
    it("normalizes yes/no answers", () => {
        expect(resolveYesNo("Yes")).toBe("yes");
        expect(resolveYesNo("No")).toBe("no");
        expect(resolveYesNo("I am authorized")).toBe("yes");
        expect(resolveYesNo("maybe")).toBeUndefined();
    });
});
describe("platform detection (generic, not URL-specific)", () => {
    it("detects Workday across different company subdomains", () => {
        expect(detectPlatform("https://workday.wd5.myworkdayjobs.com/en-US/Workday/job/X", "")).toBe("workday");
        expect(detectPlatform("https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIA/job/Y", "")).toBe("workday");
        expect(detectPlatform("https://salesforce.wd1.myworkdayjobs.com/en-US/External/job/Z", "")).toBe("workday");
    });
    it("detects Greenhouse and Lever", () => {
        expect(detectPlatform("https://boards.greenhouse.io/acme/jobs/123", "")).toBe("greenhouse");
        expect(detectPlatform("https://jobs.lever.co/acme/abc", "")).toBe("lever");
    });
    it("falls back to generic", () => {
        expect(detectPlatform("https://careers.example.com/apply", "")).toBe("generic");
    });
});
