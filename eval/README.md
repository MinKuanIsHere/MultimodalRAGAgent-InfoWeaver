# Measurements

These programs measure the platform from outside, through its HTTP API. They do not change or import the product code.

```bash
make -C eval test                # needs no network and no evaluation data
make -C eval all NAME=<new name> # judge-check, prepare, control, dev, judge, summary
```

If a measurement stops, run it again with the same `NAME` and it continues. A question that was asked is never asked again. To measure again from the start, choose another `NAME`.

## What you need

- Python 3.12 or later, make, Docker and ffmpeg on the host. No Python packages.
- A running platform with the files imported. `DEV_API` is its address, `http://127.0.0.1:8080` by default.
- `JUDGE_CLIENT`: a Python file with `JudgeConfig`, `judge_answer` and `create_judge_fn`. We used the judge of an earlier project, which is not public, so it is not in this repository. The model is `gpt-oss-120b`. `JUDGE_MODEL` chooses another one.
- `QUESTIONS`: the question file of the HippoCamp subset. Its license does not allow sharing the files, so get them from the [HippoCamp project](https://github.com/synvo-ai/HippoCamp). Only `dev`, `rehearsal` and `held-out` need it.
- `workspace/eval/control.json` for the picture controls. `control.example.json` shows the format.

Without these settings, the two files are looked for in `workspace/eval/` as `judge_client.py` and `questions.json`. To keep your own defaults, put them in `eval/local.mk`.

## Your own questions

```bash
SET=<question file> DEV_API=http://127.0.0.1:<port> MAX_CALLS=300 make -C eval questions NAME=<new name>
```

- `examples/questions.json` shows the format. This uses no HippoCamp questions, but still needs `JUDGE_CLIENT`.
- Each question is asked three times, and at least two runs must be correct. Runs with the same question that are already on the platform count too, oldest first.
- A question with `expected` set to `insufficient` does not go to the judge. It is correct only when the run ends as `insufficient`.
- Model calls for the import are not counted here, so subtract them from `MAX_CALLS`. `RUN_RESERVE` and `JUDGE_RESERVE` are the calls kept free before each run and before scoring.

## Another library

```bash
DEV_API=http://127.0.0.1:<port> PLATFORM_DIR=<checkout of the service> MAX_CALLS=1000 make -C eval library NAME=<new name>
```

- Asks one showcase question and the development questions on a service that is already running. It only asks and reads.
- `PLATFORM_DIR` is the code of the platform. Its commit is recorded, and the service for the picture controls starts from it. If it is an export without git, add `PLATFORM_COMMIT=<commit>`. It stops if the files differ from that commit.
- Only the picture controls: `make -C eval judge-check prepare control judge summary NAME=<new name>`.
- First write `workspace/eval/<NAME>/showcase.json` with `item`, `question`, `truth`, `files`, and `existing`, the run ids on the service that must be counted. There are three runs, and at least two must be correct.
- Uploaded files are in `uploads/<file name>`, so files are compared with the reference by name only.

## Held-out questions

```bash
make -C eval rehearsal   # the same steps with two development questions, to see that everything works
make -C eval held-out    # the measurement, once. If it stops, run it again and it continues
```

- Only total scores are shown. Ids, questions, answers and error messages are not, and exceptions show only their type.
- The raw data is in `workspace/eval/held-out/`. Do not open it. Do not look at the web page on port 8186 or at `make logs` during the measurement, and do not run `judge-input` yourself.
- The service runs on port 8186 with a copy of the database, because the web page lists the questions.
- At least 8 of the 15 questions must be correct. The limit is 1,800 model calls, rehearsal included.

## Scoring, fixed before the measurements

- The judge compares an answer with the reference answer, at temperature 0. Its yes or no decides. Each answer is scored once.
- A run is correct only when its status is `answered` and the judge says `yes`. Failed runs, timeouts and `insufficient` are wrong, and are not repeated.
- Development questions: three runs each, at least two correct. At least 6 of the 10 questions must be correct. Picture controls: two runs each, and both must be correct.
- The judge is checked first. Reference answers must get `yes`. An unrelated sentence and the answer to another question must get `no`. If one of them is different, the measurement stops.
- Every citation must be a unit that `read` or `view` returned in that run, and the API must be able to return its original file and picture.

## Limits

- The development measurement uses only the listed development questions and stops at any other id. Held-out questions can only be used with `held-out`.
- Reference answers are used only by the judge and the summary. They are never sent to the platform.
- At most 1,500 model calls and 3 hours. Near the limit no new question is asked, and the rest is listed as not run.
- The key reaches the container only through `--env-file` in the `Makefile`.

Questions, answers and traces are in `workspace/eval/<NAME>/`, which git ignores.
