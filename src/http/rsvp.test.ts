import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmailMessage } from "../application/ports";
import { runReminderTick } from "../application/reminder-worker";
import { createMemberId } from "../domain/member";
import { createOccasionId } from "../domain/occasion";
import { createOccurrenceYear } from "../domain/occasion-reminder";
import { rsvps } from "../infrastructure/db/schema";
import {
  buildRsvpUrl,
  createRsvpSigningSecret,
  signRsvpToken,
  type RsvpSigningSecret,
  type SignedRsvpToken,
} from "../infrastructure/security/rsvp-token";
import { createUtcTimestamp, type UtcTimestamp } from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import {
  createFakeClock,
  createFakeEmailSender,
  createInMemoryImageStore,
  type FakeClock,
  type FakeEmailSender,
} from "../testing/fakes";
import { createApp } from "./app";

const APP_BASE_URL = "https://alaala.test";

function mustTimestamp(raw: string): UtcTimestamp {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test timestamp: ${raw}`);
  }
  return result.value;
}

function mustSecret(raw: string): RsvpSigningSecret {
  const result = createRsvpSigningSecret(raw);
  if (!result.ok) {
    throw new Error(`Invalid test signing secret: ${result.error}`);
  }
  return result.value;
}

const TEST_RSVP_SECRET = mustSecret("alaala-http-rsvp-test-signing-secret-0123456789");
const OTHER_RSVP_SECRET = mustSecret("different-rsvp-signing-secret-for-tamper-tests-9876");

type SignedUpMember = {
  readonly id: string;
  readonly handle: string;
  readonly displayName: string;
  readonly email: string;
  readonly cookie: string;
};

function buildHarness(
  testDb: TestDatabase,
  options: {
    readonly isoNow?: string;
    readonly omitSecret?: boolean;
  } = {},
): {
  readonly app: ReturnType<typeof createApp>;
  readonly clock: FakeClock;
  readonly emailSender: FakeEmailSender;
} {
  const clock = createFakeClock(mustTimestamp(options.isoNow ?? "2026-05-10T09:00:00.000Z"));
  const emailSender = createFakeEmailSender();
  const secret = options.omitSecret === true ? undefined : TEST_RSVP_SECRET;
  const app = createApp({
    db: testDb.client,
    clock,
    emailSender,
    imageStore: createInMemoryImageStore(),
    appBaseUrl: APP_BASE_URL,
    ...(secret !== undefined ? { rsvpSigningSecret: secret } : {}),
  });
  return { app, clock, emailSender };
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

function getRecordProperty(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) {
    throw new Error(`Expected object to read property ${key}`);
  }
  return Reflect.get(obj, key);
}

function mustStringProperty(obj: unknown, key: string): string {
  const value = getRecordProperty(obj, key);
  if (typeof value !== "string") {
    throw new Error(`Expected string property ${key}`);
  }
  return value;
}

function extractRsvpLinkFromEmail(email: EmailMessage): {
  readonly pathWithQuery: string;
  readonly token: string;
} {
  const match = /https:\/\/alaala\.test(\/rsvp\?token=([A-Za-z0-9_.%-]+))/.exec(email.text);
  const pathWithQuery = match?.[1];
  const encodedToken = match?.[2];
  if (pathWithQuery === undefined || encodedToken === undefined) {
    throw new Error(`RSVP link missing from email: ${email.text}`);
  }
  return { pathWithQuery, token: decodeURIComponent(encodedToken) };
}

async function signupMember(
  app: ReturnType<typeof createApp>,
  emailSender: FakeEmailSender,
  params: {
    readonly handle: string;
    readonly email: string;
    readonly displayName: string;
    readonly birthdate?: string;
    readonly timezone?: string;
    readonly verify?: boolean;
  },
): Promise<SignedUpMember> {
  const beforeCount = emailSender.sent.length;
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
    throw new Error(`Signup failed (${String(response.status)}): ${await response.text()}`);
  }

  const body: unknown = await response.json();
  const member = getRecordProperty(body, "member");
  const signedUp: SignedUpMember = {
    id: mustStringProperty(member, "id"),
    handle: mustStringProperty(member, "handle"),
    displayName: mustStringProperty(member, "displayName"),
    email: params.email,
    cookie: extractSessionCookie(response),
  };

  if (params.verify === true) {
    const email = emailSender.sent[beforeCount];
    if (email === undefined) {
      throw new Error(`Missing verification email for ${params.handle}`);
    }
    const match = /\/verify-email\?token=([^\s"<]+)/.exec(email.text);
    const rawToken = match?.[1];
    if (rawToken === undefined) {
      throw new Error(`Verification token missing in email for ${params.handle}`);
    }
    const verifyRes = await app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: decodeURIComponent(rawToken) }),
    });
    if (verifyRes.status !== 200) {
      throw new Error(
        `Verify email failed (${String(verifyRes.status)}): ${await verifyRes.text()}`,
      );
    }
  }

  return signedUp;
}

async function loginMember(app: ReturnType<typeof createApp>, email: string): Promise<string> {
  const response = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: "correct horse battery staple",
    }),
  });
  if (response.status !== 200) {
    throw new Error(`Login failed (${String(response.status)}): ${await response.text()}`);
  }
  return extractSessionCookie(response);
}

async function makeFriends(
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
    throw new Error(`Friend request failed (${String(sendRes.status)}): ${await sendRes.text()}`);
  }
  const sendBody = await sendRes.json();
  const friendshipId = mustStringProperty(getRecordProperty(sendBody, "friendship"), "id");

  const acceptRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
    method: "POST",
    headers: { cookie: recipient.cookie },
  });
  if (acceptRes.status !== 200) {
    throw new Error(
      `Accept friendship failed (${String(acceptRes.status)}): ${await acceptRes.text()}`,
    );
  }

  return friendshipId;
}

async function createOccasionViaApi(
  app: ReturnType<typeof createApp>,
  host: SignedUpMember,
  payload: Record<string, unknown>,
): Promise<string> {
  const response = await app.request("/api/occasions", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: host.cookie },
    body: JSON.stringify(payload),
  });
  if (response.status !== 201) {
    throw new Error(
      `Create occasion failed (${String(response.status)}): ${await response.text()}`,
    );
  }
  const body = await response.json();
  return mustStringProperty(getRecordProperty(body, "occasion"), "id");
}

function signTestToken(params: {
  readonly occasionId: string;
  readonly occurrenceYear: number;
  readonly memberId: string;
  readonly secret?: RsvpSigningSecret;
}): SignedRsvpToken {
  const occasionId = createOccasionId(params.occasionId);
  const occurrenceYear = createOccurrenceYear(params.occurrenceYear);
  const memberId = createMemberId(params.memberId);
  if (!occasionId.ok || !occurrenceYear.ok || !memberId.ok) {
    throw new Error("Invalid test RSVP token payload");
  }
  return signRsvpToken(
    {
      occasionId: occasionId.value,
      occurrenceYear: occurrenceYear.value,
      memberId: memberId.value,
    },
    params.secret ?? TEST_RSVP_SECRET,
  );
}

async function postRsvpForm(
  app: ReturnType<typeof createApp>,
  fields: Record<string, string>,
): Promise<Response> {
  return app.request("/rsvp", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
}

describe("Prefetcher-safe signed RSVP confirmation and host breakdown", () => {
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

  it("renders Occasion summary, message, links, and Going/Not Going controls on GET without mutating DB, then records and updates RSVP on POST", async () => {
    const { app, emailSender } = buildHarness(testDb, { isoNow: "2026-05-10T09:00:00.000Z" });
    const host = await signupMember(app, emailSender, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice",
      timezone: "Asia/Manila",
      verify: true,
    });
    const friend = await signupMember(app, emailSender, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob",
      verify: true,
    });
    await makeFriends(app, host, friend);

    const occasionId = await createOccasionViaApi(app, host, {
      title: "Rooftop <Dinner> & Games",
      message: "Bring snacks!\nSee you on the roof.",
      recurrence: "one_off",
      date: "2026-05-20",
      localTime: "18:30",
      leadDays: 7,
      audience: { kind: "all_friends" },
      links: {
        googleMapsUrl: "https://maps.example.com/rooftop",
        websiteUrl: "https://party.example.com/info",
      },
    });

    const token = signTestToken({
      occasionId,
      occurrenceYear: 2026,
      memberId: friend.id,
    });
    const rsvpUrl = new URL(buildRsvpUrl(APP_BASE_URL, token));

    // Prefetcher-safe GET (no session cookie required)
    const getRes = await app.request(`${rsvpUrl.pathname}${rsvpUrl.search}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toContain("text/html");
    expect(getRes.headers.get("cache-control")).toContain("no-store");
    expect(getRes.headers.get("referrer-policy")).toBe("no-referrer");

    const getHtml = await getRes.text();
    expect(getHtml).toContain("Rooftop &lt;Dinner&gt; &amp; Games");
    expect(getHtml).toContain("Alice");
    expect(getHtml).toContain("@alice");
    expect(getHtml).toContain("2026-05-20");
    expect(getHtml).toContain("18:30");
    expect(getHtml).toContain("Asia/Manila");
    expect(getHtml).toContain("Bring snacks!<br>See you on the roof.");
    expect(getHtml).toContain("https://maps.example.com/rooftop");
    expect(getHtml).toContain("https://party.example.com/info");
    expect(getHtml).toContain('rel="noopener noreferrer"');
    expect(getHtml).toContain('method="post"');
    expect(getHtml).toContain('value="going"');
    expect(getHtml).toContain('value="not_going"');

    // Verify GET left database state completely unchanged
    const rowsAfterGet = await testDb.client.db
      .select()
      .from(rsvps)
      .where(eq(rsvps.occasionId, occasionId));
    expect(rowsAfterGet).toHaveLength(0);

    // POST Going
    const goingRes = await postRsvpForm(app, { token, response: "going" });
    expect(goingRes.status).toBe(200);
    expect(await goingRes.text()).toContain("Your RSVP has been saved: Going.");

    // Repeated POST Going is idempotent (still 1 row)
    const repeatRes = await postRsvpForm(app, { token, response: "going" });
    expect(repeatRes.status).toBe(200);

    const rowsAfterGoing = await testDb.client.db
      .select()
      .from(rsvps)
      .where(eq(rsvps.occasionId, occasionId));
    expect(rowsAfterGoing).toHaveLength(1);
    expect(rowsAfterGoing[0]?.response).toBe("going");

    // Friend changes answer to Not Going before the Occasion date
    const notGoingRes = await postRsvpForm(app, { token, response: "not_going" });
    expect(notGoingRes.status).toBe(200);
    expect(await notGoingRes.text()).toContain("Your RSVP has been saved: Not Going.");

    const rowsAfterSwitch = await testDb.client.db
      .select()
      .from(rsvps)
      .where(eq(rsvps.occasionId, occasionId));
    expect(rowsAfterSwitch).toHaveLength(1);
    expect(rowsAfterSwitch[0]?.response).toBe("not_going");

    // Subsequent GET reflects the current response without mutating
    const getAfterSwitch = await app.request(`${rsvpUrl.pathname}${rsvpUrl.search}`);
    expect(getAfterSwitch.status).toBe(200);
    const afterSwitchHtml = await getAfterSwitch.text();
    expect(afterSwitchHtml).toContain("<strong>Current response:</strong> Not Going");
    expect(afterSwitchHtml).toContain('value="not_going" aria-pressed="true"');
  });

  it("rejects tampered tokens, missing tokens, invalid responses, and unconfigured servers without mutating state", async () => {
    const { app, emailSender } = buildHarness(testDb, { isoNow: "2026-05-10T09:00:00.000Z" });
    const host = await signupMember(app, emailSender, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice",
      verify: true,
    });
    const friend = await signupMember(app, emailSender, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob",
      verify: true,
    });
    await makeFriends(app, host, friend);
    const occasionId = await createOccasionViaApi(app, host, {
      title: "Secret Brunch",
      recurrence: "one_off",
      date: "2026-05-20",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });

    const validToken = signTestToken({ occasionId, occurrenceYear: 2026, memberId: friend.id });
    const tamperedToken = `${validToken.slice(0, -1)}${validToken.endsWith("A") ? "B" : "A"}`;
    const wrongSecretToken = signTestToken({
      occasionId,
      occurrenceYear: 2026,
      memberId: friend.id,
      secret: OTHER_RSVP_SECRET,
    });

    // Missing token
    const missingGet = await app.request("/rsvp");
    expect(missingGet.status).toBe(400);
    expect(await missingGet.text()).toContain("Invalid RSVP link");

    // Tampered token on GET and POST
    const tamperedGet = await app.request(`/rsvp?token=${encodeURIComponent(tamperedToken)}`);
    expect(tamperedGet.status).toBe(400);
    const tamperedHtml = await tamperedGet.text();
    expect(tamperedHtml).toContain("Invalid RSVP link");
    expect(tamperedHtml).not.toContain("Secret Brunch");

    const tamperedPost = await postRsvpForm(app, { token: tamperedToken, response: "going" });
    expect(tamperedPost.status).toBe(400);

    // Wrong signing secret
    const wrongSecretPost = await postRsvpForm(app, {
      token: wrongSecretToken,
      response: "going",
    });
    expect(wrongSecretPost.status).toBe(400);

    // Invalid response value with valid token does not mutate DB
    const badResponsePost = await postRsvpForm(app, { token: validToken, response: "maybe" });
    expect(badResponsePost.status).toBe(400);
    const badResponseHtml = await badResponsePost.text();
    expect(badResponseHtml).toContain("Please choose Going or Not Going.");
    expect(badResponseHtml).toContain("Secret Brunch");

    const storedRows = await testDb.client.db.select().from(rsvps);
    expect(storedRows).toHaveLength(0);

    // Unconfigured signing secret returns 503
    const unconfigured = buildHarness(testDb, { omitSecret: true });
    const unconfiguredGet = await unconfigured.app.request(
      `/rsvp?token=${encodeURIComponent(validToken)}`,
    );
    expect(unconfiguredGet.status).toBe(503);
    const unconfiguredPost = await postRsvpForm(unconfigured.app, {
      token: validToken,
      response: "going",
    });
    expect(unconfiguredPost.status).toBe(503);
  });

  it("enforces host-timezone expiration (including leap-day observation), Cancelled Occasion status, and unfriended/de-invited rejection", async () => {
    const { app, clock, emailSender } = buildHarness(testDb, {
      isoNow: "2026-05-20T15:59:59.000Z", // 2026-05-20 23:59:59 Asia/Manila
    });
    const host = await signupMember(app, emailSender, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice",
      timezone: "Asia/Manila",
      verify: true,
    });
    const bob = await signupMember(app, emailSender, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob",
      verify: true,
    });
    const carol = await signupMember(app, emailSender, {
      handle: "carol",
      email: "carol@example.com",
      displayName: "Carol",
      verify: true,
    });
    const bobFriendshipId = await makeFriends(app, host, bob);
    await makeFriends(app, host, carol);

    const partyId = await createOccasionViaApi(app, host, {
      title: "Midnight Tea",
      recurrence: "one_off",
      date: "2026-05-20",
      leadDays: 3,
      audience: { kind: "selected_friends", inviteeIds: [bob.id, carol.id] },
    });

    const bobToken = signTestToken({ occasionId: partyId, occurrenceYear: 2026, memberId: bob.id });

    // At 23:59:59 Asia/Manila on the Occasion date, Bob can still RSVP
    const lastSecondPost = await postRsvpForm(app, { token: bobToken, response: "going" });
    expect(lastSecondPost.status).toBe(200);

    // 1 second later (2026-05-21 00:00:00 Asia/Manila), link is expired and rejects mutations
    clock.set(mustTimestamp("2026-05-20T16:00:00.000Z"));
    const expiredGet = await app.request(`/rsvp?token=${encodeURIComponent(bobToken)}`);
    expect(expiredGet.status).toBe(410);
    const expiredHtml = await expiredGet.text();
    expect(expiredHtml).toContain("This RSVP link has expired.");
    expect(expiredHtml).not.toContain("<form");

    const expiredPost = await postRsvpForm(app, { token: bobToken, response: "not_going" });
    expect(expiredPost.status).toBe(410);
    const bobRow = await testDb.client.db
      .select()
      .from(rsvps)
      .where(and(eq(rsvps.occasionId, partyId), eq(rsvps.memberId, bob.id)));
    expect(bobRow[0]?.response).toBe("going");

    // Rewind clock to before a Cancelled Occasion
    clock.set(mustTimestamp("2026-05-15T09:00:00.000Z"));
    const cancelledId = await createOccasionViaApi(app, host, {
      title: "Beach Picnic",
      recurrence: "one_off",
      date: "2026-05-25",
      leadDays: 5,
      audience: { kind: "selected_friends", inviteeIds: [bob.id, carol.id] },
    });
    const cancelledBobToken = signTestToken({
      occasionId: cancelledId,
      occurrenceYear: 2026,
      memberId: bob.id,
    });
    const cancelledCarolToken = signTestToken({
      occasionId: cancelledId,
      occurrenceYear: 2026,
      memberId: carol.id,
    });

    // Cancel the Occasion
    const cancelRes = await app.request(`/api/occasions/${cancelledId}/cancel`, {
      method: "POST",
      headers: { cookie: host.cookie },
    });
    expect(cancelRes.status).toBe(200);

    const cancelledGet = await app.request(
      `/rsvp?token=${encodeURIComponent(cancelledCarolToken)}`,
    );
    expect(cancelledGet.status).toBe(410);
    const cancelledHtml = await cancelledGet.text();
    expect(cancelledHtml).toContain("Beach Picnic");
    expect(cancelledHtml).toContain("This Occasion has been cancelled");
    expect(cancelledHtml).not.toContain("<form");

    const cancelledPost = await postRsvpForm(app, {
      token: cancelledCarolToken,
      response: "going",
    });
    expect(cancelledPost.status).toBe(410);

    // Unfriend Bob -> Bob receives 403 on both active and cancelled occasions without leaking titles
    const activeUpcomingId = await createOccasionViaApi(app, host, {
      title: "Private Supper Club",
      recurrence: "one_off",
      date: "2026-06-10",
      leadDays: 7,
      audience: { kind: "selected_friends", inviteeIds: [bob.id, carol.id] },
    });
    const activeBobToken = signTestToken({
      occasionId: activeUpcomingId,
      occurrenceYear: 2026,
      memberId: bob.id,
    });
    const activeCarolToken = signTestToken({
      occasionId: activeUpcomingId,
      occurrenceYear: 2026,
      memberId: carol.id,
    });

    // Bob RSVPs before unfriending
    expect((await postRsvpForm(app, { token: activeBobToken, response: "going" })).status).toBe(
      200,
    );

    const unfriendRes = await app.request(`/api/friendships/${bobFriendshipId}`, {
      method: "DELETE",
      headers: { cookie: host.cookie },
    });
    expect(unfriendRes.status).toBe(200);

    // Unfriended recipient gets 403 and no occasion details leaked
    const unfriendedGet = await app.request(`/rsvp?token=${encodeURIComponent(activeBobToken)}`);
    expect(unfriendedGet.status).toBe(403);
    const unfriendedHtml = await unfriendedGet.text();
    expect(unfriendedHtml).toContain("You are no longer invited");
    expect(unfriendedHtml).not.toContain("Private Supper Club");

    const unfriendedPost = await postRsvpForm(app, { token: activeBobToken, response: "going" });
    expect(unfriendedPost.status).toBe(403);

    // Even on a cancelled occasion, unfriended recipient gets 403 and sees no details
    const unfriendedCancelledGet = await app.request(
      `/rsvp?token=${encodeURIComponent(cancelledBobToken)}`,
    );
    expect(unfriendedCancelledGet.status).toBe(403);
    expect(await unfriendedCancelledGet.text()).not.toContain("Beach Picnic");

    // Unfriending deleted Bob's upcoming RSVP while preserving Bob's past RSVP (partyId on 2026-05-20 is upcoming relative to 2026-05-15, let's check activeUpcomingId was cleaned)
    const remainingUpcomingBobRsvps = await testDb.client.db
      .select()
      .from(rsvps)
      .where(and(eq(rsvps.occasionId, activeUpcomingId), eq(rsvps.memberId, bob.id)));
    expect(remainingUpcomingBobRsvps).toHaveLength(0);

    // Carol is still invited and can RSVP, until host removes her from SelectedFriends (if we add another friend Dave)
    const dave = await signupMember(app, emailSender, {
      handle: "dave",
      email: "dave@example.com",
      displayName: "Dave",
      verify: true,
    });
    await makeFriends(app, host, dave);
    const updateAudienceRes = await app.request(`/api/occasions/${activeUpcomingId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: host.cookie },
      body: JSON.stringify({ audience: { kind: "selected_friends", inviteeIds: [dave.id] } }),
    });
    expect(updateAudienceRes.status).toBe(200);

    const deinvitedGet = await app.request(`/rsvp?token=${encodeURIComponent(activeCarolToken)}`);
    expect(deinvitedGet.status).toBe(403);
    expect(await deinvitedGet.text()).not.toContain("Private Supper Club");
    expect((await postRsvpForm(app, { token: activeCarolToken, response: "going" })).status).toBe(
      403,
    );

    // Leap-day annual Occasion (1996-02-29 observed on 2027-02-28 in Asia/Manila)
    const leapOccasionId = await createOccasionViaApi(app, host, {
      title: "Leap Year Gala",
      recurrence: "annual",
      date: "1996-02-29",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });
    const daveLeapToken = signTestToken({
      occasionId: leapOccasionId,
      occurrenceYear: 2027,
      memberId: dave.id,
    });
    // 2027-02-28 23:59:59 Asia/Manila = 2027-02-28T15:59:59.000Z -> still open
    clock.set(mustTimestamp("2027-02-28T15:59:59.000Z"));
    expect((await postRsvpForm(app, { token: daveLeapToken, response: "going" })).status).toBe(200);
    // 2027-03-01 00:00:00 Asia/Manila = 2027-02-28T16:00:00.000Z -> expired
    clock.set(mustTimestamp("2027-02-28T16:00:00.000Z"));
    expect((await app.request(`/rsvp?token=${encodeURIComponent(daveLeapToken)}`)).status).toBe(
      410,
    );
  });

  it("exposes host-only RSVP breakdown (Going, Not Going, Pending), rejects non-hosts with 403, and documents endpoint in OpenAPI", async () => {
    const { app, clock, emailSender } = buildHarness(testDb, {
      isoNow: "2026-05-10T09:00:00.000Z",
    });
    const host = await signupMember(app, emailSender, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice",
      timezone: "America/New_York",
      verify: true,
    });
    const bob = await signupMember(app, emailSender, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob",
      verify: true,
    });
    const carol = await signupMember(app, emailSender, {
      handle: "carol",
      email: "carol@example.com",
      displayName: "Carol",
      verify: true,
    });
    const outsider = await signupMember(app, emailSender, {
      handle: "outsider",
      email: "outsider@example.com",
      displayName: "Outsider",
      verify: true,
    });
    await makeFriends(app, host, bob);
    await makeFriends(app, host, carol);

    const occasionId = await createOccasionViaApi(app, host, {
      title: "Annual Reunion",
      recurrence: "annual",
      date: "2025-05-20",
      leadDays: 7,
      audience: { kind: "all_friends" },
    });

    // Unauthenticated -> 401
    expect((await app.request(`/api/occasions/${occasionId}/rsvps`)).status).toBe(401);

    // Invited friend -> 403
    const friendRes = await app.request(`/api/occasions/${occasionId}/rsvps`, {
      headers: { cookie: bob.cookie },
    });
    expect(friendRes.status).toBe(403);
    expect(await friendRes.json()).toMatchObject({ error: { code: "FORBIDDEN" } });

    // Non-friend outsider -> 403
    const outsiderRes = await app.request(`/api/occasions/${occasionId}/rsvps`, {
      headers: { cookie: outsider.cookie },
    });
    expect(outsiderRes.status).toBe(403);

    // Unknown occasionId -> 404
    const notFoundRes = await app.request(`/api/occasions/${randomUUID()}/rsvps`, {
      headers: { cookie: host.cookie },
    });
    expect(notFoundRes.status).toBe(404);

    // Invalid occasionId -> 400
    const badIdRes = await app.request("/api/occasions/not-a-uuid/rsvps", {
      headers: { cookie: host.cookie },
    });
    expect(badIdRes.status).toBe(400);

    // Invalid occurrenceYear -> 400 (non-numeric and before anchor year 2025)
    expect(
      (
        await app.request(`/api/occasions/${occasionId}/rsvps?occurrenceYear=abc`, {
          headers: { cookie: host.cookie },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(`/api/occasions/${occasionId}/rsvps?occurrenceYear=2024`, {
          headers: { cookie: host.cookie },
        })
      ).status,
    ).toBe(400);

    // Host views upcoming 2026 breakdown (default year) before anyone responds -> both Pending
    const initialRes = await app.request(`/api/occasions/${occasionId}/rsvps`, {
      headers: { cookie: host.cookie },
    });
    expect(initialRes.status).toBe(200);
    expect(await initialRes.json()).toEqual({
      breakdown: {
        occasionId,
        occurrenceYear: 2026,
        occurrenceDate: "2026-05-20",
        counts: { going: 0, notGoing: 0, pending: 2, total: 2 },
        going: [],
        notGoing: [],
        pending: [
          { member: { id: bob.id, handle: "bob", displayName: "Bob" } },
          { member: { id: carol.id, handle: "carol", displayName: "Carol" } },
        ],
      },
    });

    // Bob RSVPs Going for 2026
    const bobToken2026 = signTestToken({ occasionId, occurrenceYear: 2026, memberId: bob.id });
    expect((await postRsvpForm(app, { token: bobToken2026, response: "going" })).status).toBe(200);

    // Move clock past 2026-05-20 and add a brand-new friend Eve in 2027
    clock.set(mustTimestamp("2027-01-15T12:00:00.000Z"));
    const hostCookie2027 = await loginMember(app, host.email);
    const hostIn2027: SignedUpMember = { ...host, cookie: hostCookie2027 };
    const eve = await signupMember(app, emailSender, {
      handle: "eve",
      email: "eve@example.com",
      displayName: "Eve",
      verify: true,
    });
    await makeFriends(app, hostIn2027, eve);

    // Historical 2026 breakdown preserves Bob's Going response and does NOT include Eve (who joined in 2027)
    const past2026Res = await app.request(
      `/api/occasions/${occasionId}/rsvps?occurrenceYear=2026`,
      { headers: { cookie: hostCookie2027 } },
    );
    expect(past2026Res.status).toBe(200);
    expect(await past2026Res.json()).toEqual({
      breakdown: {
        occasionId,
        occurrenceYear: 2026,
        occurrenceDate: "2026-05-20",
        counts: { going: 1, notGoing: 0, pending: 0, total: 1 },
        going: [
          {
            member: { id: bob.id, handle: "bob", displayName: "Bob" },
            respondedAt: "2026-05-10T09:00:00.000Z",
          },
        ],
        notGoing: [],
        pending: [],
      },
    });

    // Default year in 2027 resolves to 2027 with Bob, Carol, and Eve all Pending
    const upcoming2027Res = await app.request(`/api/occasions/${occasionId}/rsvps`, {
      headers: { cookie: hostCookie2027 },
    });
    expect(upcoming2027Res.status).toBe(200);
    expect(await upcoming2027Res.json()).toMatchObject({
      breakdown: {
        occurrenceYear: 2027,
        occurrenceDate: "2027-05-20",
        counts: { going: 0, notGoing: 0, pending: 3, total: 3 },
      },
    });

    // Verify OpenAPI spec documents GET /api/occasions/{occasionId}/rsvps
    const openApiRes = await app.request("/api/openapi.json");
    expect(openApiRes.status).toBe(200);
    expect(await openApiRes.json()).toMatchObject({
      paths: {
        "/api/occasions/{occasionId}/rsvps": {
          get: {
            responses: {
              "200": {},
              "400": {},
              "401": {},
              "403": {},
              "404": {},
            },
          },
        },
      },
    });
  });

  it("connects runReminderTick -> captured email link -> GET + POST through createApp -> host breakdown end-to-end", async () => {
    // 2026-06-13 09:00:00 America/New_York (EDT, UTC-4) = 2026-06-13T13:00:00.000Z
    const { app, clock, emailSender } = buildHarness(testDb, {
      isoNow: "2026-06-01T12:00:00.000Z",
    });

    const host = await signupMember(app, emailSender, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice",
      timezone: "America/New_York",
      birthdate: "1995-11-20",
      verify: true,
    });
    const bob = await signupMember(app, emailSender, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob",
      birthdate: "1994-12-10",
      verify: true,
    });
    const carol = await signupMember(app, emailSender, {
      handle: "carol",
      email: "carol@example.com",
      displayName: "Carol",
      birthdate: "1994-12-15",
      verify: true,
    });
    const eve = await signupMember(app, emailSender, {
      handle: "eve",
      email: "eve@example.com",
      displayName: "Eve",
      birthdate: "1994-12-20",
      verify: true,
    });
    const frank = await signupMember(app, emailSender, {
      handle: "frank",
      email: "frank@example.com",
      displayName: "Frank",
      birthdate: "1994-12-25",
      verify: true,
    });

    await makeFriends(app, host, bob);
    await makeFriends(app, host, carol);
    await makeFriends(app, host, eve);
    await makeFriends(app, host, frank);

    const occasionId = await createOccasionViaApi(app, host, {
      title: "Summer Solstice Potluck",
      message: "Bring your favorite dish!",
      recurrence: "one_off",
      date: "2026-06-20",
      localTime: "17:00",
      leadDays: 7,
      audience: { kind: "selected_friends", inviteeIds: [bob.id, carol.id, eve.id] },
      links: {
        googleMapsUrl: "https://maps.example.com/solstice-park",
      },
    });

    // Clear verification emails so we only inspect reminder emails
    emailSender.clear();

    // Advance to dispatch instant: 2026-06-13 09:00 EDT = 2026-06-13T13:00:00.000Z
    clock.set(mustTimestamp("2026-06-13T13:00:00.000Z"));
    const tick = await runReminderTick({
      db: testDb.client,
      clock,
      emailSender,
      appBaseUrl: APP_BASE_URL,
      rsvpSigningSecret: TEST_RSVP_SECRET,
    });
    expect(tick.sent).toBe(3);
    expect(emailSender.sent).toHaveLength(3);

    const emailByRecipient = new Map(emailSender.sent.map((message) => [message.to, message]));
    const bobEmail = emailByRecipient.get("bob@example.com");
    const carolEmail = emailByRecipient.get("carol@example.com");
    const eveEmail = emailByRecipient.get("eve@example.com");
    expect(emailByRecipient.get("frank@example.com")).toBeUndefined();
    expect(bobEmail).toBeDefined();
    expect(carolEmail).toBeDefined();
    expect(eveEmail).toBeDefined();
    if (bobEmail === undefined || carolEmail === undefined || eveEmail === undefined) {
      throw new Error("Expected reminder emails for Bob, Carol, and Eve");
    }

    const bobLink = extractRsvpLinkFromEmail(bobEmail);
    const carolLink = extractRsvpLinkFromEmail(carolEmail);
    const eveLink = extractRsvpLinkFromEmail(eveEmail);

    // Email prefetcher visits all 3 links via GET -> zero RSVP mutations
    expect((await app.request(bobLink.pathWithQuery)).status).toBe(200);
    expect((await app.request(carolLink.pathWithQuery)).status).toBe(200);
    const eveGet = await app.request(eveLink.pathWithQuery);
    expect(eveGet.status).toBe(200);
    expect(await eveGet.text()).toContain("Summer Solstice Potluck");
    expect(await testDb.client.db.select().from(rsvps)).toHaveLength(0);

    // Bob submits Going, then switches to Not Going, then switches back to Going
    clock.set(mustTimestamp("2026-06-14T10:00:00.000Z"));
    expect((await postRsvpForm(app, { token: bobLink.token, response: "going" })).status).toBe(200);
    clock.set(mustTimestamp("2026-06-14T11:00:00.000Z"));
    expect((await postRsvpForm(app, { token: bobLink.token, response: "not_going" })).status).toBe(
      200,
    );
    clock.set(mustTimestamp("2026-06-15T12:00:00.000Z"));
    expect((await postRsvpForm(app, { token: bobLink.token, response: "going" })).status).toBe(200);

    // Carol submits Not Going
    clock.set(mustTimestamp("2026-06-15T14:00:00.000Z"));
    expect(
      (await postRsvpForm(app, { token: carolLink.token, response: "not_going" })).status,
    ).toBe(200);

    // Eve never submits POST -> remains Pending
    const breakdownRes = await app.request(
      `/api/occasions/${occasionId}/rsvps?occurrenceYear=2026`,
      { headers: { cookie: host.cookie } },
    );
    expect(breakdownRes.status).toBe(200);
    expect(await breakdownRes.json()).toEqual({
      breakdown: {
        occasionId,
        occurrenceYear: 2026,
        occurrenceDate: "2026-06-20",
        counts: {
          going: 1,
          notGoing: 1,
          pending: 1,
          total: 3,
        },
        going: [
          {
            member: { id: bob.id, handle: "bob", displayName: "Bob" },
            respondedAt: "2026-06-15T12:00:00.000Z",
          },
        ],
        notGoing: [
          {
            member: { id: carol.id, handle: "carol", displayName: "Carol" },
            respondedAt: "2026-06-15T14:00:00.000Z",
          },
        ],
        pending: [{ member: { id: eve.id, handle: "eve", displayName: "Eve" } }],
      },
    });

    // Invited friend Bob cannot view host breakdown -> 403
    const bobBreakdownRes = await app.request(
      `/api/occasions/${occasionId}/rsvps?occurrenceYear=2026`,
      { headers: { cookie: bob.cookie } },
    );
    expect(bobBreakdownRes.status).toBe(403);
  });

  it("preserves past RSVPs on unfriend, excludes unfriended/de-invited members after date passes or cancellation, and returns 400 HTML on malformed POST bodies", async () => {
    const { app, clock, emailSender } = buildHarness(testDb, {
      isoNow: "2026-05-10T09:00:00.000Z",
    });

    const host = await signupMember(app, emailSender, {
      handle: "alice",
      email: "alice@example.com",
      displayName: "Alice",
      timezone: "UTC",
      birthdate: "1995-11-20",
      verify: true,
    });
    const bob = await signupMember(app, emailSender, {
      handle: "bob",
      email: "bob@example.com",
      displayName: "Bob",
      birthdate: "1994-12-10",
      verify: true,
    });
    const carol = await signupMember(app, emailSender, {
      handle: "carol",
      email: "carol@example.com",
      displayName: "Carol",
      birthdate: "1994-12-15",
      verify: true,
    });
    const dave = await signupMember(app, emailSender, {
      handle: "dave",
      email: "dave@example.com",
      displayName: "Dave",
      birthdate: "1994-12-20",
      verify: true,
    });

    const bobFriendshipId = await makeFriends(app, host, bob);
    await makeFriends(app, host, carol);
    await makeFriends(app, host, dave);

    // 1. Past Occasion (2026-05-11): Bob RSVPs Going before it passes
    const pastOccasionId = await createOccasionViaApi(app, host, {
      title: "Spring Coffee",
      recurrence: "one_off",
      date: "2026-05-11",
      leadDays: 1,
      audience: { kind: "all_friends" },
    });
    const pastBobToken = signTestToken({
      occasionId: pastOccasionId,
      occurrenceYear: 2026,
      memberId: bob.id,
    });
    expect((await postRsvpForm(app, { token: pastBobToken, response: "going" })).status).toBe(200);

    // 2. Upcoming Occasion (2026-05-20): dispatch reminders to Bob, Carol, Dave; Bob & Carol RSVP Going
    const upcomingOccasionId = await createOccasionViaApi(app, host, {
      title: "Garden Dinner",
      recurrence: "one_off",
      date: "2026-05-20",
      leadDays: 7,
      audience: { kind: "selected_friends", inviteeIds: [bob.id, carol.id, dave.id] },
    });

    // Advance to 2026-05-13T09:00Z -> Spring Coffee (2026-05-11) is now PAST; Garden Dinner (2026-05-20) dispatches
    clock.set(mustTimestamp("2026-05-13T09:00:00.000Z"));
    const tick = await runReminderTick({
      db: testDb.client,
      clock,
      emailSender,
      appBaseUrl: APP_BASE_URL,
      rsvpSigningSecret: TEST_RSVP_SECRET,
    });
    expect(tick.sent).toBe(3);

    const upcomingBobToken = signTestToken({
      occasionId: upcomingOccasionId,
      occurrenceYear: 2026,
      memberId: bob.id,
    });
    const upcomingCarolToken = signTestToken({
      occasionId: upcomingOccasionId,
      occurrenceYear: 2026,
      memberId: carol.id,
    });
    expect((await postRsvpForm(app, { token: upcomingBobToken, response: "going" })).status).toBe(
      200,
    );
    expect((await postRsvpForm(app, { token: upcomingCarolToken, response: "going" })).status).toBe(
      200,
    );

    // Unfriend Bob AFTER Spring Coffee passed, BEFORE Garden Dinner happens
    expect(
      (
        await app.request(`/api/friendships/${bobFriendshipId}`, {
          method: "DELETE",
          headers: { cookie: host.cookie },
        })
      ).status,
    ).toBe(200);

    // De-invite Carol from Garden Dinner via PATCH (leaving only Dave)
    expect(
      (
        await app.request(`/api/occasions/${upcomingOccasionId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie: host.cookie },
          body: JSON.stringify({
            audience: { kind: "selected_friends", inviteeIds: [dave.id] },
          }),
        })
      ).status,
    ).toBe(200);

    // Past RSVP for Spring Coffee is preserved even after unfriending Bob
    const pastBreakdownRes = await app.request(`/api/occasions/${pastOccasionId}/rsvps`, {
      headers: { cookie: host.cookie },
    });
    expect(pastBreakdownRes.status).toBe(200);
    expect(await pastBreakdownRes.json()).toMatchObject({
      breakdown: {
        counts: { going: 1, notGoing: 0, pending: 0, total: 1 },
        going: [{ member: { id: bob.id, handle: "bob", displayName: "Bob" } }],
      },
    });

    // Advance past Garden Dinner (2026-05-22): neither unfriended Bob nor de-invited Carol reappear!
    clock.set(mustTimestamp("2026-05-22T09:00:00.000Z"));
    const expiredGardenBreakdownRes = await app.request(
      `/api/occasions/${upcomingOccasionId}/rsvps`,
      { headers: { cookie: host.cookie } },
    );
    expect(expiredGardenBreakdownRes.status).toBe(200);
    expect(await expiredGardenBreakdownRes.json()).toEqual({
      breakdown: {
        occasionId: upcomingOccasionId,
        occurrenceYear: 2026,
        occurrenceDate: "2026-05-20",
        counts: { going: 0, notGoing: 0, pending: 1, total: 1 },
        going: [],
        notGoing: [],
        pending: [{ member: { id: dave.id, handle: "dave", displayName: "Dave" } }],
      },
    });

    // Malformed multipart POST to /rsvp returns 400 HTML (not 500 JSON)
    const malformedPost = await app.request("/rsvp", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=broken-boundary" },
      body: "--wrong-body-without-boundary",
    });
    expect(malformedPost.status).toBe(400);
    expect(malformedPost.headers.get("content-type")).toContain("text/html");
    expect(await malformedPost.text()).toContain("Invalid RSVP submission");
  });
});
