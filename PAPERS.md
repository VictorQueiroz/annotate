# The research behind it

What each paper found, what annotate does because of it, and what is still open. "Read" means that the relevant pages
were read. The others are known by their abstracts only, and nothing here relies on them yet.

## Why ask people at all

| Paper                                                                                                                                                        | What it found                                                                                                                                          | What annotate does                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| [Training language models to follow instructions with human feedback](https://www.alphaxiv.org/abs/2203.02155?utm_source=alphaxiv-mcp&utm_medium=mcp) (read) | A 1.3B model tuned on people's judgments was preferred to the 175B GPT-3. About 40 people gave them, and they agreed with each other 72.6% of the time | Makes one person's judgment fast to collect, and keeps each person's annotations apart |
| [Judging LLM-as-a-Judge with MT-Bench](https://www.alphaxiv.org/abs/2306.05685?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                                | GPT-4 agreed with experts 85% of the time, people with each other 81%, both without ties. It also favoured the option in a certain place               | Lets a model label, and mixes the order of the options for each task                   |

## Why not trust the labels as they are

| Paper                                                                                                                  | What it found                                                                                                                                                                            | What annotate does                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [Large Language Model Hacking](https://www.alphaxiv.org/abs/2509.08825?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)  | 13 million labels, 18 models, 37 tasks. About 31% of the conclusions were wrong with the best models and 50% with small ones. Corrections prevent false findings but miss more real ones | Warns after `label`, records the exact model, instructions and questions of each run, and gives numbers only with margins |
| [Just Put a Human in the Loop?](https://www.alphaxiv.org/abs/2507.15821?utm_source=alphaxiv-mcp&utm_medium=mcp) (read) | 410 people who saw a model's suggestion were not faster, and their overlap with it rose from about 40% to over 80%                                                                       | Never shows the model's label to the person who checks it                                                                 |

## How to correct them

| Paper                                                                                                                                                       | What it found                                                                                                 | What annotate does                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [Can Unconfident LLM Annotations Be Used for Confident Conclusions?](https://www.alphaxiv.org/abs/2408.15204?utm_source=alphaxiv-mcp&utm_medium=mcp) (read) | Choosing what people check by the model's own confidence saved at least 25% of the human labels in five tasks | Asks the model how sure it is, and spends half of the budget where it is not                 |
| [Active Statistical Inference](https://www.alphaxiv.org/abs/2403.03208?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                                       | Margins stay valid when items are picked by doubt, if each answer is weighted by its chance of being picked   | Weights this way. The other half of the budget is spread evenly, so every item can be picked |
| [The Alternative Annotator Test](https://www.alphaxiv.org/abs/2501.10970?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                                     | Three or more people and 50 to 100 items can tell whether a model may replace a person                        | Not yet. It needs several people on the same audit                                           |

## How agents should reach it

| Paper                                                                                                                                    | What it found                                                                                                                                                                                                                                        | What annotate does                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Is Bash All You Need?](https://www.alphaxiv.org/abs/2609.11999?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                           | On two benchmarks of office work, a shell alone scored 5 to 25 points higher than typed tools alone, with 19 to 72% fewer tokens. Typed tools beside a shell added nothing that could be measured                                                    | Keeps the command line first. The MCP server only starts it                                     |
| [CLI-First Development for AI Agents](https://www.alphaxiv.org/abs/2612.25155?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)             | One product, six tasks. Learning a command line from its help cost 1.6 to 2 times as much as a small MCP server. With one page of commands the costs were about equal. A server made from every command cost 1.3 to 1.8 times as much as a small one | Offers four tools and not one for each command, and says the steps in the server's instructions |
| [The Scaffolding Matters More Than the Interface](https://www.alphaxiv.org/abs/2608.08654?utm_source=alphaxiv-mcp&utm_medium=mcp) (read) | One task, seven agents. MCP cost 0.43 to 29 times as much as the command line, with a median of 0.93, so neither is cheaper in general                                                                                                               | Makes no promise about cost                                                                     |
| [MCP-GRANITE](https://www.alphaxiv.org/abs/2609.24161?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                                     | Nine small local models. Four tools finished 16% more tasks than 8 to 10 small ones, and 34% more than a single one                                                                                                                                  | Groups the commands by purpose: `read`, `wait`, `page` and `run`                                |

## Other annotation tools

| Paper                                                                                                                        | What it found                                                                                                                                                                 | What annotate does                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Human-in-the-Loop Nugget Annotation](https://www.alphaxiv.org/abs/2606.29033?utm_source=alphaxiv-mcp&utm_medium=mcp) (read) | A design, without measurements: the person decides first, and the model only helps afterwards                                                                                 | The same. An agent has no tool to write an annotation                                                 |
| [Annotrace](https://www.alphaxiv.org/abs/2610.23284?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                           | People and models label the steps of an agent's work with the same questions. Two models agreed on 91% of 22 answers, with κ 0.82                                             | `annotate import` and `annotate agreement`. No model answers first, because it pulls the person along |
| [CALICO](https://www.alphaxiv.org/abs/2609.14726?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                              | Improving a model's instructions with one person's labels raised its agreement with that person by 13 and 7 points, for two people. It did not carry over to the other person | Not yet. `annotate report` shows the mistakes, but nothing changes the instructions                   |
| [LabelBuddy](https://www.alphaxiv.org/abs/2603.04293?utm_source=alphaxiv-mcp&utm_medium=mcp) (read)                          | Sections on a waveform that a model draws first and several people review. No results yet                                                                                     | Has the sections, but shows no model's guess first, because it pulls the person along                 |

## What our own check shows

`test/audit.test.ts` simulates eight situations a thousand times each, such as a model that is confidently wrong, one that
is useless, and an answer that is rare. With about 100 checks of mostly 5,000 items, the 95% margin held the truth in 95
to 100 of 100 repeats. These are simulations with invented models, not a study with people.

Three limits remain. A correction makes margins wider than plain counting would. An answer that is very rare needs more
checks than 100. And the result follows the person's judgment, so a person who is wrong moves it.

## Known by abstract only, for later work

- [Prediction-Powered Inference](https://www.alphaxiv.org/abs/2301.09633?utm_source=alphaxiv-mcp&utm_medium=mcp) and
  [PPI++](https://www.alphaxiv.org/abs/2311.01453?utm_source=alphaxiv-mcp&utm_medium=mcp): averages, regressions and other
  results beyond shares.
- [Anytime-valid inference with adaptive human auditing](https://www.alphaxiv.org/abs/2611.15197?utm_source=alphaxiv-mcp&utm_medium=mcp):
  numbers that may be looked at before the end.
- [Validating judges when people overlap little](https://www.alphaxiv.org/abs/2609.31857?utm_source=alphaxiv-mcp&utm_medium=mcp)
  and [AltRA-Test](https://www.alphaxiv.org/abs/2611.26073?utm_source=alphaxiv-mcp&utm_medium=mcp): replacing a person when
  nobody labelled the same items.
- [Decomposing judge uncertainty](https://www.alphaxiv.org/abs/2609.06444?utm_source=alphaxiv-mcp&utm_medium=mcp): better
  doubt than the model's own number.
- [Multi-perspective annotations](https://www.alphaxiv.org/abs/2603.21404?utm_source=alphaxiv-mcp&utm_medium=mcp): when
  people disagree for good reasons.
- [Several imperfect measurements](https://www.alphaxiv.org/abs/2608.18294?utm_source=alphaxiv-mcp&utm_medium=mcp): using
  more than one model.
- [Disagreement between models to improve the questions](https://www.alphaxiv.org/abs/2609.26926?utm_source=alphaxiv-mcp&utm_medium=mcp).
- [Model priors bias annotations](https://www.alphaxiv.org/abs/2612.33457?utm_source=alphaxiv-mcp&utm_medium=mcp).
