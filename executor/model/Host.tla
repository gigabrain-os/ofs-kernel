---------------------------- MODULE Host ----------------------------
(* The protocol between one home, the hosts that open it and the adapter behind the trusted
   functions, for one task (BUILD.md 5, API.md). Each guard of the protocol is a constant:
   TRUE is the protocol, FALSE takes the guard away. With every guard on, TLC finds the five
   invariants to hold; with any one off, it finds a trace that breaks one of them.
   model/check.mjs runs all six cases. test/model.test.mjs replays the five traces on the host. *)
EXTENDS Naturals, Sequences

CONSTANTS CommitFirst,  \* a result is committed before the host goes on from it
          SameId,       \* work that is dispatched again keeps its effect ID
          OneWriter,    \* a home is open in one host at a time
          OwnGate,      \* an answer counts only for the gate occurrence it names
          HumanOnly     \* an answer counts only from the human authority

Hosts == {"a", "b"}
Plan == <<"work", "work", "gate", "work", "gate">>   \* then the task ends
End == Len(Plan) + 1
Gates == {p \in 1..Len(Plan) : Plan[p] = "gate"}

VARIABLES pos,       \* journal: the position in the plan the task has reached
          log,       \* journal: the positions settled, in the order they were committed
          answered,  \* journal: <<gate, sender, gate the answer named>> for each answer taken
          up,        \* the hosts that have the home open
          mem,       \* the position each open host holds in memory
          call,      \* the running call of each host, or Idle
          ids,       \* effect IDs issued so far; used only when SameId is off
          stored,    \* adapter: the effect IDs whose result it keeps
          done,      \* adapter: how often the work of each position was done
          called     \* the positions whose function was called at least once

vars == <<pos, log, answered, up, mem, call, ids, stored, done, called>>
Idle == [p |-> 0, id |-> 0, ran |-> FALSE]

Init == /\ pos = 1 /\ log = <<>> /\ answered = {}
        /\ up = {} /\ mem = [h \in Hosts |-> 1] /\ call = [h \in Hosts |-> Idle]
        /\ ids = 0 /\ stored = {} /\ done = [p \in 1..Len(Plan) |-> 0] /\ called = {}

\* A host opens the home and derives the task from the journal.
Open(h) == /\ h \notin up
           /\ OneWriter => up = {}
           /\ up' = up \cup {h}
           /\ mem' = [mem EXCEPT ![h] = pos]
           /\ UNCHANGED <<pos, log, answered, call, ids, stored, done, called>>

\* A host dies, or closes, at any step. Its memory and its running call are gone.
Crash(h) == /\ h \in up
            /\ up' = up \ {h}
            /\ call' = [call EXCEPT ![h] = Idle]
            /\ UNCHANGED <<pos, log, answered, mem, ids, stored, done, called>>

\* A host calls the function for the position it holds. The effect ID follows from the
\* position, so a call made again after a crash carries the ID of the first one.
Dispatch(h) == /\ h \in up /\ call[h] = Idle
               /\ mem[h] < End /\ Plan[mem[h]] = "work"
               /\ SameId \/ ids < 3
               /\ LET id == IF SameId THEN mem[h] ELSE Len(Plan) + ids + 1
                  IN call' = [call EXCEPT ![h] = [p |-> mem[h], id |-> id, ran |-> FALSE]]
               /\ ids' = IF SameId THEN ids ELSE ids + 1
               /\ called' = called \cup {mem[h]}
               /\ UNCHANGED <<pos, log, answered, up, mem, stored, done>>

\* The adapter does the work of an effect ID once and returns what it stored after that.
Run(h) == /\ h \in up /\ call[h] # Idle /\ ~call[h].ran
          /\ call' = [call EXCEPT ![h].ran = TRUE]
          /\ stored' = stored \cup {call[h].id}
          /\ done' = IF call[h].id \in stored THEN done
                     ELSE [done EXCEPT ![call[h].p] = @ + 1]
          /\ UNCHANGED <<pos, log, answered, up, mem, ids, called>>

Commit(p) == /\ pos' = p + 1
             /\ log' = Append(log, p)

\* A host takes the result of its call. With CommitFirst the journal and the memory move
\* together; without it the memory moves now and the journal later, in Persist.
Settle(h) == /\ h \in up /\ call[h].ran /\ call[h].p = mem[h]
             /\ call' = [call EXCEPT ![h] = Idle]
             /\ mem' = [mem EXCEPT ![h] = @ + 1]
             /\ IF CommitFirst THEN Commit(mem[h]) ELSE UNCHANGED <<pos, log>>
             /\ UNCHANGED <<answered, up, ids, stored, done, called>>

Persist(h) == /\ ~CommitFirst /\ h \in up /\ pos < mem[h]
              /\ Commit(pos)
              /\ UNCHANGED <<answered, up, mem, call, ids, stored, done, called>>

\* Someone answers a gate. The sender is the human or an agent, and the answer names a gate.
Answer(h, by, gate) == /\ h \in up /\ mem[h] < End /\ Plan[mem[h]] = "gate"
                       /\ pos = mem[h]
                       /\ HumanOnly => by = "human"
                       /\ OwnGate => gate = mem[h]
                       /\ answered' = answered \cup {<<mem[h], by, gate>>}
                       /\ Commit(mem[h])
                       /\ mem' = [mem EXCEPT ![h] = @ + 1]
                       /\ UNCHANGED <<up, call, ids, stored, done, called>>

Next == \E h \in Hosts :
          \/ Open(h) \/ Crash(h) \/ Dispatch(h) \/ Run(h) \/ Settle(h) \/ Persist(h)
          \/ \E by \in {"human", "agent"}, gate \in Gates : Answer(h, by, gate)

Spec == Init /\ [][Next]_vars

NoEffectTwice == \A p \in 1..Len(Plan) : done[p] <= 1
NothingOnUnpersisted == \A p \in called : pos >= p
OneRecordEach == \A i, j \in 1..Len(log) : i # j => log[i] # log[j]
OnlyTheHuman == \A a \in answered : a[2] = "human"
OnlyItsOwnGate == \A a \in answered : a[3] = a[1]
=====================================================================
