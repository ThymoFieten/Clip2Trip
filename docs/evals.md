# How reading reels and planning trips are tested

`npm test` checks the code. It can't tell whether a changed question to the AI model gives better pins or better trips: that is what `npm run test-model` is
for ([how to run it](ai-providers.md#testing-it)). This page is for people who change a prompt, a check or the tasks. The code is in [bench/](../bench).

## The rules

| Rule | Where it is |
|---|---|
| A task is a starting state, an input and a check | Trips (`trips*.ts`): saved places, preferences and a route, then a question or a wish, then the checks. Reels (`reel-tasks.ts`): the pins already on the map, a reel, and where the new pins have to land |
| Grade what happened, not what the model says | The checks look at the days and pins that were saved. A pin with the right name in the wrong spot is wrong |
| Code first | Every check is code. A model judges one thing only: whether a note *tells* the travellers something, where code sees no more than that a word is in it. It gets one yes-or-no question (`judge.ts`) |
| Check the judge | `npm run test-model judge` first gives the judge notes with a known answer, and counts the good and the bad ones apart. Under 90% on either, it doesn't count |
| Many runs, old and new, on the same tasks | `npm run test-model against main` |
| Hold some tasks back | `held: true` on a trip or reel. Reports give only their score |
| Critical failures have their own gate | `critical` on a check. One of them fails the gate, however good the average is |

## Changing a prompt

1. Commit nothing yet; change `artifact/src`.
2. `npm run test-model against main` runs the 5 trips of `full`, the written reels and what is held back, three times with each version. `runs 5` makes it more
   certain, `reels` or `only nz,par stage days` makes it smaller. It says how many questions that is before it starts.
3. Read the first line of the report:
   - **Take the new version**: it scores better, or about the same with at least 3% fewer tokens.
   - **Keep the old version**: critical failures went up, or it scores worse, also when that is only on the tasks held back.
   - **No clear difference**, or **can't tell**: more runs, or it doesn't matter.

The range behind a difference is where it would lie in 90 of 100 repeats. `against HEAD` with nothing changed shows how much two runs of the same version differ.

Only `artifact/src` of the other commit is used. The server's part, the tasks and the checks are those of your folder, so both versions are held to the same.

## The tasks held back

They show whether a change helps in general or only on the tasks it was made for. That works only as long as nobody improves a prompt by looking at what went wrong
on them. If you did look, take `held` off and write a new one.

## Critical failures

A place planned on a day it is closed, something they said to skip, a day without a plan, a booked item moved, a flight or train home that is missed, something a
traveller can't do, a wish carried out that can't be done. For reels: a pin the map shows as sure that is in the wrong country, more than 25 km off, not what the reel is
about, or there though nothing says where it is.

## Facts the checks look up

- **Timetable**: a train, bus or ferry shorter than the real timetable allows, or a flight faster than the distance allows, costs points. Where there is no
  timetable the check has no opinion.
- **Names only on screen**: a reel task with `frame` has its picture in `bench/frames`. The pin has to land right and has to say "check the name"; shown as sure, it fails.

## Adding one

- **A reel**: write it in `reel-tasks.ts`, with invented accounts and a real place whose point you looked up on OpenStreetMap. Give a wrong answer it has to catch in `test/evals.test.ts`.
  A reel your own map got wrong is a good start: first find the place yourself from only what the reel says, and see that the right answer gets placed. Then write a new caption; don't copy the creator's.
- **A check of a trip**: give a good and a bad day in `test/plan-bench.test.ts`.
- **A `say` on a wish**: give the same `claim` three good and three bad notes in `judge.ts`. The bad ones have the right words and still don't tell it.

Keep results of models out of the repository.
