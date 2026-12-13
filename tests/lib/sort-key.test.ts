import { expect, test } from "vitest";
import { keyAfter, keyBetween } from "@/lib/sort-key";

test("keyAfter(null) は 1000", () => expect(keyAfter(null)).toBe(1000));
test("keyAfter(n) は n+1000", () => expect(keyAfter(5000)).toBe(6000));
test("keyBetween は両端の中点", () => expect(keyBetween(1000, 2000)).toBe(1500));
test("keyBetween(null, b) は b-1000", () => expect(keyBetween(null, 1000)).toBe(0));
test("keyBetween(a, null) は a+1000", () => expect(keyBetween(1000, null)).toBe(2000));
