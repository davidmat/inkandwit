/**
 * The library the screens are drawn with: one owner's reading on software, AI and design.
 * Every value is typed by the contract's schemas, so a change to the API shows up here.
 * Each area of the app has its part of it beside its screens; what is used by more than one is
 * exported by the area it belongs to, and `make.ts` holds what all of them are made with.
 */

export * from "./add/fixtures.ts";
export * from "./desk/fixtures.ts";
export * from "./device/fixtures.ts";
export * from "./encyclopedia/fixtures.ts";
export * from "./feeds/fixtures.ts";
export * from "./librarian/fixtures.ts";
export * from "./library/fixtures.ts";
export { NOW } from "./make.ts";
export * from "./membership/fixtures.ts";
export * from "./reader/fixtures.ts";
export * from "./session/fixtures.ts";
