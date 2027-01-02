import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { occasionReminderDispatches } from "../infrastructure/db/schema";
import { createUtcTimestamp } from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import {
  createFakeClock,
  createFakeEmailSender,
  createInMemoryImageStore,
  type FakeClock,
} from "../testing/fakes";
import { createApp, type AppAdapters } from "./app";

function mustTimestamp(raw: string) {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test timestamp: ${raw}`);
  }
  return result.value;
}

type SignedUpMember = {
  readonly id: string;
  readonly handle: string;
  readonly displayName: string;
  readonly cookie: string;
};

function buildHarness(
  testDb: TestDatabase,
  options: {
    readonly isoNow?: string;
    readonly onUnfriendCleanup?: AppAdapters["onUnfriendCleanup"];
  } = {},
): {
  readonly app: ReturnType<typeof createApp>;
  readonly clock: FakeClock;
} {
  const clock = createFakeClock(mustTimestamp(options.isoNow ?? "2026-05-01T09:00:00.000Z"));
  const app = createApp({
    db: testDb.client,
    clock,
    emailSender: createFakeEmailSender(),
    imageStore: createInMemoryImageStore(),
    appBaseUrl: "https://alaala.test",
    ...(options.onUnfriendCleanup !== undefined
      ? { onUnfriendCleanup: options.onUnfriendCleanup }
      : {}),
  });
  return { app, clock };
}

function extractSessionCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (setCookie === null) {
    throw new Error("Expected Set-Cookie header");
  }
  const pair = setCookie.split(";")[0];
  if (pair?.startsWith("alaala_session=") !== true) {
    throw new Error(`Expected alaala_session cookie, got: ${setCookie}`);
  }
  return pair;
}

async function signupMember(
  app: ReturnType<typeof createApp>,
  params: {
    readonly handle: string;
    readonly email: string;
    readonly displayName: string;
    readonly birthdate?: string;
    readonly timezone?: string;
  },
): Promise<SignedUpMember> {
  const response = await app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: params.email,
      password: "correct horse battery staple",
      handle: params.handle,
      displayName: params.displayName,
      birthdate: params.birthdate ?? "1995-05-10",
      timezone: params.timezone ?? "Asia/Manila",
    }),
  });
  if (response.status !== 201) {
    throw new Error(`Failed test signup (${String(response.status)}): ${await response.text()}`);
  }

  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("member" in body)) {
    throw new Error("Unexpected signup response body");
  }
  const member: unknown = Reflect.get(body, "member");
  if (typeof member !== "object" || member === null) {
    throw new Error("Unexpected member payload");
  }
  const id: unknown = Reflect.get(member, "id");
  const handle: unknown = Reflect.get(member, "handle");
  const displayName: unknown = Reflect.get(member, "displayName");
  if (typeof id !== "string" || typeof handle !== "string" || typeof displayName !== "string") {
    throw new Error("Missing member fields in signup response");
  }

  return {
    id,
    handle,
    displayName,
    cookie: extractSessionCookie(response),
  };
}

function getRecordProperty(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) {
    throw new Error(`Expected object to read property ${key}`);
  }
  return Reflect.get(obj, key);
}

describe("Occasions API", () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  afterAll(async () => {
    await testDb.teardown();
  });

  it("provisions an Active annual default Birthday on signup, syncs birthdate updates, allows edit/pause/resume, and rejects delete/cancel", async () => {
    const { app, clock } = buildHarness(testDb);
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
      birthdate: "1995-05-10",
    });

    const listRes = await app.request("/api/occasions", {
      headers: { cookie: alice.cookie },
    });
    expect(listRes.status).toBe(200);
    const listBody: unknown = await listRes.json();
    const occasionsList = getRecordProperty(listBody, "occasions");
    expect(Array.isArray(occasionsList)).toBe(true);
    if (!Array.isArray(occasionsList) || occasionsList.length !== 1) {
      throw new Error("Expected exactly 1 default Birthday Occasion on signup");
    }

    const birthday: unknown = occasionsList[0];
    const birthdayId = getRecordProperty(birthday, "id");
    expect(typeof birthdayId).toBe("string");
    if (typeof birthdayId !== "string") {
      throw new Error("Expected string birthday id");
    }

    expect(birthday).toMatchObject({
      id: birthdayId,
      hostId: alice.id,
      title: "Alice Reyes's Birthday",
      message: null,
      recurrence: {
        kind: "annual",
        date: "1995-05-10",
        isDefaultBirthday: true,
      },
      localTime: null,
      leadDays: 7,
      audience: { kind: "all_friends" },
      links: {
        facebookUrl: null,
        websiteUrl: null,
        googleMapsUrl: null,
        externalSignupUrl: null,
      },
      lifecycle: { status: "active" },
    });

    // Updating Member birthdate synchronizes the default Birthday Occasion date
    clock.set(mustTimestamp("2026-05-01T10:00:00.000Z"));
    const profileRes = await app.request("/api/members/me", {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({ birthdate: "1996-02-29" }),
    });
    expect(profileRes.status).toBe(200);

    const getRes = await app.request(`/api/occasions/${birthdayId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getRecordProperty(getBody, "occasion")).toMatchObject({
      id: birthdayId,
      recurrence: {
        kind: "annual",
        date: "1996-02-29",
        isDefaultBirthday: true,
      },
    });

    // Attempting to hard-delete or cancel the default Birthday is rejected
    const deleteRes = await app.request(`/api/occasions/${birthdayId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(deleteRes.status).toBe(409);
    expect(await deleteRes.json()).toMatchObject({
      error: { code: "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED" },
    });

    const cancelRes = await app.request(`/api/occasions/${birthdayId}/cancel`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(cancelRes.status).toBe(409);
    expect(await cancelRes.json()).toMatchObject({
      error: { code: "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED" },
    });

    // Editing, pausing, and resuming the default Birthday succeed
    clock.set(mustTimestamp("2026-05-01T11:00:00.000Z"));
    const editRes = await app.request(`/api/occasions/${birthdayId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Alice's Leap-Year Birthday Bash",
        message: "Join me for dinner!",
        localTime: "19:00",
        leadDays: 14,
        links: {
          websiteUrl: "https://alaala.test/birthday",
        },
      }),
    });
    expect(editRes.status).toBe(200);
    expect(await editRes.json()).toMatchObject({
      occasion: {
        id: birthdayId,
        title: "Alice's Leap-Year Birthday Bash",
        message: "Join me for dinner!",
        localTime: "19:00",
        leadDays: 14,
        links: {
          facebookUrl: null,
          websiteUrl: "https://alaala.test/birthday",
          googleMapsUrl: null,
          externalSignupUrl: null,
        },
      },
    });

    clock.set(mustTimestamp("2026-05-01T12:00:00.000Z"));
    const pauseRes = await app.request(`/api/occasions/${birthdayId}/pause`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(pauseRes.status).toBe(200);
    expect(await pauseRes.json()).toMatchObject({
      occasion: {
        id: birthdayId,
        lifecycle: { status: "paused", pausedAt: "2026-05-01T12:00:00.000Z" },
      },
    });

    clock.set(mustTimestamp("2026-05-01T13:00:00.000Z"));
    const resumeRes = await app.request(`/api/occasions/${birthdayId}/resume`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(resumeRes.status).toBe(200);
    expect(await resumeRes.json()).toMatchObject({
      occasion: {
        id: birthdayId,
        lifecycle: { status: "active" },
      },
    });
  });

  it("supports custom one-off and annual Occasions CRUD, pause/resume (annual only), and host isolation", async () => {
    const { app, clock } = buildHarness(testDb);
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
    });
    const bob = await signupMember(app, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob Santos",
    });
    const charlie = await signupMember(app, {
      handle: "charlie",
      email: "charlie@example.com",
      displayName: "Charlie Cruz",
    });

    const friendshipId = await becomeFriends(app, alice, bob);
    expect(friendshipId).toBeTruthy();

    // Create a custom one-off Occasion with SelectedFriends and all optional links
    const createOneOffRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "  Housewarming Dinner  ",
        message: "Bring a story to share!",
        recurrence: "one_off",
        date: "2026-08-15",
        localTime: "18:30",
        leadDays: 5,
        audience: { kind: "selected_friends", inviteeIds: [bob.id, bob.id] },
        links: {
          facebookUrl: "https://facebook.com/events/123",
          websiteUrl: "https://alaala.test/dinner",
          googleMapsUrl: "https://maps.google.com/?q=Manila",
          externalSignupUrl: "https://lu.ma/dinner",
        },
      }),
    });
    expect(createOneOffRes.status).toBe(201);
    const oneOffBody: unknown = await createOneOffRes.json();
    const oneOff = getRecordProperty(oneOffBody, "occasion");
    const oneOffId = String(getRecordProperty(oneOff, "id"));

    expect(oneOff).toMatchObject({
      hostId: alice.id,
      title: "Housewarming Dinner",
      message: "Bring a story to share!",
      recurrence: { kind: "one_off", date: "2026-08-15" },
      localTime: "18:30",
      leadDays: 5,
      audience: {
        kind: "selected_friends",
        invitees: [{ id: bob.id, handle: "bob", displayName: "Bob Santos" }],
      },
      links: {
        facebookUrl: "https://facebook.com/events/123",
        websiteUrl: "https://alaala.test/dinner",
        googleMapsUrl: "https://maps.google.com/?q=Manila",
        externalSignupUrl: "https://lu.ma/dinner",
      },
      lifecycle: { status: "active" },
    });

    // One-off Occasions cannot be paused
    const pauseOneOffRes = await app.request(`/api/occasions/${oneOffId}/pause`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(pauseOneOffRes.status).toBe(409);
    expect(await pauseOneOffRes.json()).toMatchObject({
      error: { code: "ONLY_ANNUAL_CAN_BE_PAUSED" },
    });

    // Update one-off Occasion: switch to all_friends, clear message & facebookUrl, keep other links
    clock.set(mustTimestamp("2026-05-02T09:00:00.000Z"));
    const patchRes = await app.request(`/api/occasions/${oneOffId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        message: null,
        localTime: null,
        audience: { kind: "all_friends" },
        links: { facebookUrl: null },
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toMatchObject({
      occasion: {
        id: oneOffId,
        message: null,
        localTime: null,
        audience: { kind: "all_friends" },
        links: {
          facebookUrl: null,
          websiteUrl: "https://alaala.test/dinner",
          googleMapsUrl: "https://maps.google.com/?q=Manila",
          externalSignupUrl: "https://lu.ma/dinner",
        },
      },
    });

    // Create a custom annual Occasion and pause/resume it
    const createAnnualRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Barkada Reunion",
        recurrence: "annual",
        date: "2026-12-20",
        leadDays: 30,
        audience: { kind: "all_friends" },
      }),
    });
    expect(createAnnualRes.status).toBe(201);
    const annualId = String(
      getRecordProperty(getRecordProperty(await createAnnualRes.json(), "occasion"), "id"),
    );

    const pauseAnnualRes = await app.request(`/api/occasions/${annualId}/pause`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(pauseAnnualRes.status).toBe(200);
    expect(await pauseAnnualRes.json()).toMatchObject({
      occasion: { id: annualId, lifecycle: { status: "paused" } },
    });

    const resumeAnnualRes = await app.request(`/api/occasions/${annualId}/resume`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(resumeAnnualRes.status).toBe(200);
    expect(await resumeAnnualRes.json()).toMatchObject({
      occasion: { id: annualId, lifecycle: { status: "active" } },
    });

    // Non-host (even an accepted friend or stranger) cannot read or mutate Alice's Occasion
    const bobGetRes = await app.request(`/api/occasions/${oneOffId}`, {
      headers: { cookie: bob.cookie },
    });
    expect(bobGetRes.status).toBe(404);

    const charlieDeleteRes = await app.request(`/api/occasions/${oneOffId}`, {
      method: "DELETE",
      headers: { cookie: charlie.cookie },
    });
    expect(charlieDeleteRes.status).toBe(404);

    // List returns default Birthday + both custom occasions
    const listRes = await app.request("/api/occasions", {
      headers: { cookie: alice.cookie },
    });
    expect(listRes.status).toBe(200);
    const list = getRecordProperty(await listRes.json(), "occasions");
    expect(Array.isArray(list)).toBe(true);
    expect(Array.isArray(list) ? list.length : 0).toBe(3);
  });

  it("rejects invalid titles, overly long messages, out-of-range leadDays, non-http(s) links, empty SelectedFriends, and non-friend invitees", async () => {
    const { app } = buildHarness(testDb);
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
    });
    const stranger = await signupMember(app, {
      handle: "stranger",
      email: "stranger@example.com",
      displayName: "Stranger",
    });

    // Invalid title, overly long message, out-of-range leadDays, javascript: URL, empty invitees
    const invalidRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "   ",
        message: "x".repeat(1001),
        recurrence: "one_off",
        date: "2026-08-15",
        leadDays: 91,
        audience: { kind: "selected_friends", inviteeIds: [] },
        links: {
          facebookUrl: "javascript:alert(1)",
          websiteUrl: "data:text/html,hi",
        },
      }),
    });
    expect(invalidRes.status).toBe(400);
    const invalidBody = await invalidRes.json();
    const errorObj = getRecordProperty(invalidBody, "error");
    const fields = getRecordProperty(errorObj, "fields");
    expect(fields).toEqual(
      expect.arrayContaining([
        { field: "title", code: "EMPTY" },
        { field: "message", code: "TOO_LONG" },
        { field: "leadDays", code: "OUT_OF_RANGE" },
        { field: "audience.inviteeIds", code: "EMPTY_INVITEES" },
        { field: "links.facebookUrl", code: "UNSUPPORTED_SCHEME" },
        { field: "links.websiteUrl", code: "UNSUPPORTED_SCHEME" },
      ]),
    );

    // Non-friend invitee rejected
    const nonFriendRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Secret Dinner",
        recurrence: "one_off",
        date: "2026-08-15",
        leadDays: 3,
        audience: { kind: "selected_friends", inviteeIds: [stranger.id] },
      }),
    });
    expect(nonFriendRes.status).toBe(400);
    expect(await nonFriendRes.json()).toEqual({
      error: {
        code: "VALIDATION_FAILED",
        fields: [{ field: "audience.inviteeIds", code: "NON_FRIEND_INVITEE" }],
      },
    });

    // Self invitee rejected
    const selfInviteRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Solo Party",
        recurrence: "one_off",
        date: "2026-08-15",
        leadDays: 3,
        audience: { kind: "selected_friends", inviteeIds: [alice.id] },
      }),
    });
    expect(selfInviteRes.status).toBe(400);
    expect(await selfInviteRes.json()).toEqual({
      error: {
        code: "VALIDATION_FAILED",
        fields: [{ field: "audience.inviteeIds", code: "NON_FRIEND_INVITEE" }],
      },
    });
  });

  it("hard-deletes a custom Occasion with no sent reminders, and requires cancellation when reminders were already sent", async () => {
    const { app, clock } = buildHarness(testDb);
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
    });
    const bob = await signupMember(app, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob Santos",
    });
    await becomeFriends(app, alice, bob);

    // Custom Occasion A: no sent reminders -> DELETE removes it cleanly
    const createARes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Draft Picnic",
        recurrence: "one_off",
        date: "2026-09-01",
        leadDays: 7,
        audience: { kind: "all_friends" },
      }),
    });
    expect(createARes.status).toBe(201);
    const occasionAId = String(
      getRecordProperty(getRecordProperty(await createARes.json(), "occasion"), "id"),
    );

    const deleteARes = await app.request(`/api/occasions/${occasionAId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(deleteARes.status).toBe(200);
    expect(await deleteARes.json()).toEqual({ deleted: true, occasionId: occasionAId });

    const getARes = await app.request(`/api/occasions/${occasionAId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(getARes.status).toBe(404);

    // Custom Occasion B: has a sent reminder dispatch -> DELETE rejected, CANCEL succeeds & preserves history
    const createBRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Anniversary Dinner",
        recurrence: "one_off",
        date: "2026-05-10",
        leadDays: 7,
        audience: { kind: "selected_friends", inviteeIds: [bob.id] },
      }),
    });
    expect(createBRes.status).toBe(201);
    const occasionBId = String(
      getRecordProperty(getRecordProperty(await createBRes.json(), "occasion"), "id"),
    );

    const sentTime = new Date("2026-05-03T01:00:00.000Z");
    const dispatchId = randomUUID();
    await testDb.client.db.insert(occasionReminderDispatches).values({
      id: dispatchId,
      occasionId: occasionBId,
      occurrenceYear: 2026,
      recipientMemberId: bob.id,
      status: "sent",
      scheduledFor: sentTime,
      sentAt: sentTime,
      failedAt: null,
      failureReason: null,
      createdAt: sentTime,
      updatedAt: sentTime,
    });

    const deleteBRes = await app.request(`/api/occasions/${occasionBId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(deleteBRes.status).toBe(409);
    expect(await deleteBRes.json()).toMatchObject({
      error: { code: "OCCASION_HAS_SENT_REMINDERS" },
    });

    clock.set(mustTimestamp("2026-05-04T09:00:00.000Z"));
    const cancelBRes = await app.request(`/api/occasions/${occasionBId}/cancel`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(cancelBRes.status).toBe(200);
    expect(await cancelBRes.json()).toMatchObject({
      occasion: {
        id: occasionBId,
        lifecycle: { status: "cancelled", cancelledAt: "2026-05-04T09:00:00.000Z" },
      },
    });

    // Historical dispatch row is preserved intact
    const remainingDispatches = await testDb.client.db
      .select({ id: occasionReminderDispatches.id, status: occasionReminderDispatches.status })
      .from(occasionReminderDispatches)
      .where(eq(occasionReminderDispatches.occasionId, occasionBId));
    expect(remainingDispatches).toEqual([{ id: dispatchId, status: "sent" }]);

    // Cancelled Occasion cannot be updated
    const updateCancelledRes = await app.request(`/api/occasions/${occasionBId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({ title: "Edited After Cancel" }),
    });
    expect(updateCancelledRes.status).toBe(409);
    expect(await updateCancelledRes.json()).toMatchObject({
      error: { code: "OCCASION_CANCELLED" },
    });
  });

  it("removes unfriended Members from each other's upcoming SelectedFriends audiences transactionally while preserving past and cancelled records", async () => {
    const { app } = buildHarness(testDb, { isoNow: "2026-05-01T09:00:00.000Z" });
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
      timezone: "Asia/Manila",
    });
    const bob = await signupMember(app, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob Santos",
      timezone: "Asia/Manila",
    });
    const charlie = await signupMember(app, {
      handle: "charlie",
      email: "charlie@example.com",
      displayName: "Charlie Cruz",
      timezone: "Asia/Manila",
    });

    const aliceBobFriendshipId = await becomeFriends(app, alice, bob);
    await becomeFriends(app, alice, charlie);
    await becomeFriends(app, bob, charlie);

    // 1. Alice upcoming one-off with [Bob, Charlie] -> Bob removed, Charlie remains
    const aliceUpcomingId = await createTestOccasion(app, alice.cookie, {
      title: "Alice Upcoming Dinner",
      recurrence: "one_off",
      date: "2026-05-10",
      leadDays: 3,
      audience: { kind: "selected_friends", inviteeIds: [bob.id, charlie.id] },
    });

    // 2. Alice annual with ONLY [Bob] -> Bob removed, Occasion remains readable with empty invitees
    const aliceAnnualSoleId = await createTestOccasion(app, alice.cookie, {
      title: "Annual Coffee",
      recurrence: "annual",
      date: "2026-06-01",
      leadDays: 7,
      audience: { kind: "selected_friends", inviteeIds: [bob.id] },
    });

    // 3. Alice past one-off (2026-04-20 < 2026-05-01) with [Bob] -> historical record preserved
    const alicePastId = await createTestOccasion(app, alice.cookie, {
      title: "Past Brunch",
      recurrence: "one_off",
      date: "2026-04-20",
      leadDays: 2,
      audience: { kind: "selected_friends", inviteeIds: [bob.id] },
    });

    // 4. Alice cancelled upcoming one-off with [Bob] -> historical record preserved
    const aliceCancelledId = await createTestOccasion(app, alice.cookie, {
      title: "Cancelled Picnic",
      recurrence: "one_off",
      date: "2026-05-20",
      leadDays: 5,
      audience: { kind: "selected_friends", inviteeIds: [bob.id] },
    });
    const cancelRes = await app.request(`/api/occasions/${aliceCancelledId}/cancel`, {
      method: "POST",
      headers: { cookie: alice.cookie },
    });
    expect(cancelRes.status).toBe(200);

    // 5. Bob upcoming one-off with [Alice, Charlie] -> Alice removed, Charlie remains
    const bobUpcomingId = await createTestOccasion(app, bob.cookie, {
      title: "Bob Game Night",
      recurrence: "one_off",
      date: "2026-05-15",
      leadDays: 2,
      audience: { kind: "selected_friends", inviteeIds: [alice.id, charlie.id] },
    });

    // Unfriend Alice and Bob
    const unfriendRes = await app.request(`/api/friendships/${aliceBobFriendshipId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(unfriendRes.status).toBe(200);

    // Verify Alice's upcoming one-off kept Charlie and removed Bob
    const aliceUpcomingRes = await app.request(`/api/occasions/${aliceUpcomingId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(aliceUpcomingRes.status).toBe(200);
    expect(await aliceUpcomingRes.json()).toMatchObject({
      occasion: {
        audience: {
          kind: "selected_friends",
          invitees: [{ id: charlie.id, handle: "charlie", displayName: "Charlie Cruz" }],
        },
      },
    });

    // Verify Alice's annual sole-invitee occasion removed Bob cleanly without crashing
    const aliceAnnualRes = await app.request(`/api/occasions/${aliceAnnualSoleId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(aliceAnnualRes.status).toBe(200);
    expect(await aliceAnnualRes.json()).toMatchObject({
      occasion: {
        audience: {
          kind: "selected_friends",
          invitees: [],
        },
      },
    });

    // Verify Alice's past and cancelled historical audiences remain intact
    const alicePastRes = await app.request(`/api/occasions/${alicePastId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(await alicePastRes.json()).toMatchObject({
      occasion: {
        audience: {
          kind: "selected_friends",
          invitees: [{ id: bob.id }],
        },
      },
    });

    const aliceCancelledRes = await app.request(`/api/occasions/${aliceCancelledId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(await aliceCancelledRes.json()).toMatchObject({
      occasion: {
        audience: {
          kind: "selected_friends",
          invitees: [{ id: bob.id }],
        },
      },
    });

    // Verify Bob's upcoming one-off removed Alice and kept Charlie
    const bobUpcomingRes = await app.request(`/api/occasions/${bobUpcomingId}`, {
      headers: { cookie: bob.cookie },
    });
    expect(bobUpcomingRes.status).toBe(200);
    expect(await bobUpcomingRes.json()).toMatchObject({
      occasion: {
        audience: {
          kind: "selected_friends",
          invitees: [{ id: charlie.id, handle: "charlie", displayName: "Charlie Cruz" }],
        },
      },
    });
  });

  it("rolls back SelectedFriends audience removal if the unfriend transaction aborts", async () => {
    const { app } = buildHarness(testDb, {
      isoNow: "2026-05-01T09:00:00.000Z",
      onUnfriendCleanup: [
        () => Promise.reject(new Error("Simulated downstream transaction failure")),
      ],
    });
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
    });
    const bob = await signupMember(app, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob Santos",
    });

    const friendshipId = await becomeFriends(app, alice, bob);
    const occasionId = await createTestOccasion(app, alice.cookie, {
      title: "Transactional Check",
      recurrence: "one_off",
      date: "2026-05-12",
      leadDays: 3,
      audience: { kind: "selected_friends", inviteeIds: [bob.id] },
    });

    const unfriendRes = await app.request(`/api/friendships/${friendshipId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(unfriendRes.status).toBe(500);

    // Bob is still invited because the whole unfriend transaction rolled back
    const getRes = await app.request(`/api/occasions/${occasionId}`, {
      headers: { cookie: alice.cookie },
    });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      occasion: {
        audience: {
          kind: "selected_friends",
          invitees: [{ id: bob.id }],
        },
      },
    });
  });

  it("exposes Occasions routes in the OpenAPI 3.1 document", async () => {
    const { app } = buildHarness(testDb);
    const docRes = await app.request("/api/openapi.json");
    expect(docRes.status).toBe(200);
    const doc = await docRes.json();
    const paths = getRecordProperty(doc, "paths");
    expect(typeof paths).toBe("object");
    expect(paths).not.toBeNull();
    if (typeof paths !== "object" || paths === null) {
      throw new Error("Expected paths object in OpenAPI document");
    }
    expect(Object.keys(paths)).toEqual(
      expect.arrayContaining([
        "/api/occasions",
        "/api/occasions/{occasionId}",
        "/api/occasions/{occasionId}/pause",
        "/api/occasions/{occasionId}/resume",
        "/api/occasions/{occasionId}/cancel",
      ]),
    );
  });

  it("rejects rescheduling a past SelectedFriends Occasion into the future or to annual when an invitee was unfriended", async () => {
    const { app } = buildHarness(testDb, { isoNow: "2026-05-01T09:00:00.000Z" });
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
    });
    const bob = await signupMember(app, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob Santos",
    });

    const friendshipId = await becomeFriends(app, alice, bob);
    const pastOccasionId = await createTestOccasion(app, alice.cookie, {
      title: "Past Reunion",
      recurrence: "one_off",
      date: "2026-04-20",
      leadDays: 3,
      audience: { kind: "selected_friends", inviteeIds: [bob.id] },
    });

    // Unfriend Bob (past one-off keeps historical invitee record)
    const unfriendRes = await app.request(`/api/friendships/${friendshipId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(unfriendRes.status).toBe(200);

    // Rescheduling the past one-off into the future without updating audience must fail
    const rescheduleFutureRes = await app.request(`/api/occasions/${pastOccasionId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({ date: "2026-06-01" }),
    });
    expect(rescheduleFutureRes.status).toBe(400);
    expect(await rescheduleFutureRes.json()).toEqual({
      error: {
        code: "VALIDATION_FAILED",
        fields: [{ field: "audience.inviteeIds", code: "NON_FRIEND_INVITEE" }],
      },
    });

    // Converting the past one-off to annual without updating audience must also fail
    const convertAnnualRes = await app.request(`/api/occasions/${pastOccasionId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({ recurrence: "annual" }),
    });
    expect(convertAnnualRes.status).toBe(400);
    expect(await convertAnnualRes.json()).toEqual({
      error: {
        code: "VALIDATION_FAILED",
        fields: [{ field: "audience.inviteeIds", code: "NON_FRIEND_INVITEE" }],
      },
    });
  });

  it("blocks hard-deleting a custom Occasion while a reminder dispatch is pending and rejects unknown audience fields", async () => {
    const { app } = buildHarness(testDb, { isoNow: "2026-05-01T09:00:00.000Z" });
    const alice = await signupMember(app, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice Reyes",
    });
    const bob = await signupMember(app, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob Santos",
    });
    await becomeFriends(app, alice, bob);

    // Unknown field on all_friends audience is rejected strictly
    const malformedAudienceRes = await app.request("/api/occasions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: alice.cookie },
      body: JSON.stringify({
        title: "Strict Audience Test",
        recurrence: "one_off",
        date: "2026-05-10",
        leadDays: 3,
        audience: { kind: "all_friends", inviteeIds: [bob.id] },
      }),
    });
    expect(malformedAudienceRes.status).toBe(400);

    // Pending dispatch blocks hard-delete just like sent dispatches
    const occasionId = await createTestOccasion(app, alice.cookie, {
      title: "In-Flight Reminder Dinner",
      recurrence: "one_off",
      date: "2026-05-10",
      leadDays: 7,
      audience: { kind: "selected_friends", inviteeIds: [bob.id] },
    });
    const scheduledTime = new Date("2026-05-03T01:00:00.000Z");
    await testDb.client.db.insert(occasionReminderDispatches).values({
      id: randomUUID(),
      occasionId,
      occurrenceYear: 2026,
      recipientMemberId: bob.id,
      status: "pending",
      scheduledFor: scheduledTime,
      sentAt: null,
      failedAt: null,
      failureReason: null,
      createdAt: scheduledTime,
      updatedAt: scheduledTime,
    });

    const deletePendingRes = await app.request(`/api/occasions/${occasionId}`, {
      method: "DELETE",
      headers: { cookie: alice.cookie },
    });
    expect(deletePendingRes.status).toBe(409);
    expect(await deletePendingRes.json()).toMatchObject({
      error: { code: "OCCASION_HAS_SENT_REMINDERS" },
    });
  });
});

async function createTestOccasion(
  app: ReturnType<typeof createApp>,
  cookie: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const res = await app.request("/api/occasions", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(payload),
  });
  if (res.status !== 201) {
    throw new Error(`Failed test occasion create (${String(res.status)}): ${await res.text()}`);
  }
  const body = await res.json();
  return String(getRecordProperty(getRecordProperty(body, "occasion"), "id"));
}

async function becomeFriends(
  app: ReturnType<typeof createApp>,
  requester: SignedUpMember,
  recipient: SignedUpMember,
): Promise<string> {
  const sendRes = await app.request("/api/friendships/requests", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: requester.cookie },
    body: JSON.stringify({ handle: recipient.handle }),
  });
  if (sendRes.status !== 201) {
    throw new Error(
      `Failed friendship request (${String(sendRes.status)}): ${await sendRes.text()}`,
    );
  }
  const body = await sendRes.json();
  const friendshipId = String(getRecordProperty(getRecordProperty(body, "friendship"), "id"));

  const acceptRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
    method: "POST",
    headers: { cookie: recipient.cookie },
  });
  if (acceptRes.status !== 200) {
    throw new Error(
      `Failed friendship accept (${String(acceptRes.status)}): ${await acceptRes.text()}`,
    );
  }
  return friendshipId;
}
