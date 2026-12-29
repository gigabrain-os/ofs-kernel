import { FINAL, fault } from "../engine/reduce.mjs";

/** Watchers of one home: each replays committed events from the journal, then receives them live. */
export class Feeds {
  #journal;
  #unfinished;
  /** @type {Set<Subscriber>} */
  #subscribers = new Set();
  #closed = false;
  /** @type {Fault | null} */
  #failure = null;

  /** @param {import("./journal.mjs").Journal} journal @param {(id: string) => boolean} unfinished */
  constructor(journal, unfinished) {
    this.#journal = journal;
    this.#unfinished = unfinished;
  }

  /** @param {unknown} id @param {unknown} after @returns {Feed} */
  watch(id, after) {
    /** @type {Subscriber | null} */
    let subscriber = null;
    /** @returns {Promise<FeedResult>} */
    const step = async () => {
      subscriber ??= this.#subscribe(id, after);
      for (;;) {
        const item = this.#take(subscriber);
        if (item !== null) return { done: false, value: item };
        if (subscriber.state === "done" && subscriber.failure !== null) throw subscriber.failure;
        if (subscriber.state === "done") return { done: true, value: undefined };
        const waiting = subscriber;
        await new Promise((resolve) => {
          waiting.wake = () => resolve(undefined);
        });
      }
    };
    /** @type {Promise<unknown>} */
    let last = Promise.resolve();
    /** @type {Feed} */
    const feed = {
      // Calls made while one is waiting are answered in order.
      next: () => {
        const result = last.then(step, step);
        last = result.catch(() => undefined);
        return result;
      },
      return: async () => {
        if (subscriber === null) subscriber = this.#idle();
        else this.#end(subscriber);
        return { done: true, value: undefined };
      },
      [Symbol.asyncIterator]: () => feed,
    };
    return feed;
  }

  /** @param {TaskEvent[]} events */
  publish(events) {
    for (const subscriber of this.#subscribers) {
      const mine = events.filter((event) => subscriber.id === null || subscriber.id === event.id);
      if (mine.length > 0) deliver(subscriber, mine);
    }
  }

  /** @param {ProgressItem} item */
  progress(item) {
    for (const subscriber of this.#subscribers) {
      if (subscriber.id === item.id) deliver(subscriber, [item]);
    }
  }

  // End every watcher. With a failure, a watcher that is still open rejects with it instead.
  /** @param {Fault} [failure] */
  close(failure) {
    this.#closed = true;
    this.#failure = failure ?? null;
    for (const subscriber of this.#subscribers) {
      subscriber.failure = this.#failure;
      this.#end(subscriber);
    }
  }

  /** @param {unknown} id @param {unknown} after @returns {Subscriber} */
  #subscribe(id, after) {
    if (this.#failure !== null) throw this.#failure;
    if (this.#closed) return this.#idle();
    if (id !== null && (typeof id !== "string" || id === "")) {
      const next = "Pass a task ID, or null for the home feed.";
      throw fault("invalid", "watch takes a nonempty task ID or null", next);
    }
    if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) {
      const next = "Pass the last seq or pos you have seen, or leave it out.";
      throw fault("invalid", "watch resumes after a whole number", next);
    }
    if (id !== null && this.#journal.pinned(id) === null) {
      throw fault("missing", `no task ${id} in this home`, "Check the ID, or start the task.");
    }
    // Everything committed up to here is replayed from the journal; everything later is queued.
    const replayed = this.#journal.last(id);
    const finished = id !== null && !this.#unfinished(id);
    /** @type {Subscriber} */
    const subscriber = { ...this.#idle(), id, cursor: after, state: "replay", replayed, finished };
    this.#subscribers.add(subscriber);
    return subscriber;
  }

  /** @returns {Subscriber} */
  #idle() {
    return {
      id: null,
      cursor: 0,
      state: "done",
      replayed: 0,
      finished: false,
      page: [],
      items: [],
      wake: null,
      failure: null,
    };
  }

  // The next item this subscriber has not seen, or null when it has to wait.
  /** @param {Subscriber} subscriber @returns {FeedItem | null} */
  #take(subscriber) {
    if (subscriber.state === "replay") {
      if (subscriber.page.length === 0) {
        const page = this.#journal.page(subscriber.id, subscriber.cursor);
        subscriber.page = page.filter(
          (event) => position(subscriber, event) <= subscriber.replayed,
        );
      }
      const event = subscriber.page.shift();
      if (event !== undefined) return this.#advance(subscriber, event);
      subscriber.state = "live";
      if (subscriber.finished) this.#end(subscriber);
    }
    // The queue holds events and progress in the order they happened.
    while (subscriber.state === "live") {
      const item = subscriber.items.shift();
      if (item === undefined) return null;
      if (!("seq" in item)) return item;
      if (position(subscriber, item) > subscriber.cursor) return this.#advance(subscriber, item);
      // A cursor beyond the end of a task still closes when the task ends.
      if (subscriber.id !== null && FINAL.includes(item.type)) this.#end(subscriber);
    }
    return null;
  }

  /** @param {Subscriber} subscriber @param {TaskEvent} event @returns {TaskEvent} */
  #advance(subscriber, event) {
    subscriber.cursor = position(subscriber, event);
    if (subscriber.id !== null && FINAL.includes(event.type)) this.#end(subscriber);
    return event;
  }

  /** @param {Subscriber} subscriber */
  #end(subscriber) {
    subscriber.state = "done";
    this.#subscribers.delete(subscriber);
    subscriber.wake?.();
  }
}

/** @param {Subscriber} subscriber @param {TaskEvent} event @returns {number} */
function position(subscriber, event) {
  return subscriber.id === null ? event.pos : event.seq;
}

/** @param {Subscriber} subscriber @param {FeedItem[]} items */
function deliver(subscriber, items) {
  subscriber.items.push(...structuredClone(items));
  subscriber.wake?.();
  subscriber.wake = null;
}
