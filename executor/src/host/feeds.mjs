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
    /** @type {Subscriber} */
    const subscriber = { id: null, cursor: 0, items: [], wake: null, done: false, failure: null };
    // The generator answers calls made while one is waiting in order.
    const items = this.#items(subscriber, id, after);
    /** @type {unknown} */
    let refused = null;
    /** @type {Feed} */
    const feed = {
      // A watcher that was refused, or open when the host stopped, rejects every later call too.
      next: () => {
        const result = items.next().then(
          (item) => {
            if (refused !== null) throw refused;
            return item;
          },
          (error) => {
            refused = error;
            throw error;
          },
        );
        // A call nobody awaits yet must not end the process when the host stops.
        result.catch(() => undefined);
        return result;
      },
      // Ending the subscriber first releases a call that is waiting for the next item.
      return: () => {
        this.#end(subscriber);
        return items.return(undefined);
      },
      [Symbol.asyncIterator]: () => feed,
    };
    return feed;
  }

  // What one watcher receives: the committed events after its cursor, then what is published.
  /** @param {Subscriber} subscriber @param {unknown} id @param {unknown} after @returns {AsyncGenerator<FeedItem, undefined, undefined>} */
  async *#items(subscriber, id, after) {
    if (this.#failure !== null) throw this.#failure;
    if (this.#closed) return;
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
    // A task that has ended is replayed whole, remarks after its end included; a watcher of a task
    // that has not meets its terminal event live and closes there.
    const replayed = this.#journal.last(id);
    const finished = id !== null && !this.#unfinished(id);
    Object.assign(subscriber, { id, cursor: after });
    this.#subscribers.add(subscriber);
    yield* this.#replay(subscriber, replayed);
    if (finished) this.#end(subscriber);
    yield* this.#live(subscriber);
    if (subscriber.failure !== null) throw subscriber.failure;
  }

  /** @param {Subscriber} subscriber @param {number} replayed @returns {Generator<TaskEvent, void, undefined>} */
  *#replay(subscriber, replayed) {
    while (!subscriber.done) {
      const page = this.#journal.page(subscriber.id, subscriber.cursor);
      if (page.length === 0) return;
      for (const event of page) {
        if (subscriber.done || position(subscriber, event) > replayed) return;
        subscriber.cursor = position(subscriber, event);
        yield event;
      }
    }
  }

  // The queue holds events and progress in the order they happened.
  /** @param {Subscriber} subscriber @returns {AsyncGenerator<FeedItem, void, undefined>} */
  async *#live(subscriber) {
    while (!subscriber.done) {
      if (subscriber.items.length === 0) {
        await new Promise((resolve) => {
          subscriber.wake = () => resolve(undefined);
        });
      }
      // Everything queued is taken in one step, so a long backlog costs no more per item.
      for (const item of subscriber.items.splice(0)) {
        if (subscriber.done) return;
        // A watcher of a task closes at its terminal event, a cursor beyond it included.
        if (subscriber.id !== null && FINAL.includes(item.type)) this.#end(subscriber);
        if (!("seq" in item)) yield item;
        else if (position(subscriber, item) > subscriber.cursor) {
          subscriber.cursor = position(subscriber, item);
          yield item;
        }
      }
    }
  }

  // Queue what just happened for the watchers it concerns. Progress has no seq and stays out of
  // the home feed.
  /** @param {FeedItem[]} items */
  publish(items) {
    for (const subscriber of this.#subscribers) {
      const mine = items.filter(
        (item) => subscriber.id === item.id || (subscriber.id === null && "seq" in item),
      );
      if (mine.length === 0) continue;
      subscriber.items.push(...structuredClone(mine));
      subscriber.wake?.();
      subscriber.wake = null;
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

  /** @param {Subscriber} subscriber */
  #end(subscriber) {
    subscriber.done = true;
    this.#subscribers.delete(subscriber);
    subscriber.wake?.();
  }
}

/** @param {Subscriber} subscriber @param {TaskEvent} event @returns {number} */
function position(subscriber, event) {
  return subscriber.id === null ? event.pos : event.seq;
}
