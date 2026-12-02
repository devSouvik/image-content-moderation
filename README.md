# Image Upload with Automatic Content Moderation (POC)

A proof of concept that lets users upload images and automatically rejects **low-quality** images (too small, blurry, pixelated or upscaled) and blocks **NSFW, violent or self-harm** images before they are stored. It is written in TypeScript and runs on Azure Functions (Node.js) and Azure Blob Storage. Content is checked by the **OpenAI Moderation API**. Quality is checked locally and by an **Azure OpenAI vision model**.

**Status:** Working POC, deployed to Azure (resource group `souvik-rg-96`). Last verified on 2026-11-26.

> **AI quality check: live since 2026-11-26** (Azure OpenAI `gpt-5.4-mini`). If the `QUALITY_AOAI_*` settings are missing or wrong, every image that passes the local checks gets 502. See [Enable the AI quality check](#enable-the-ai-quality-check).

## Contents

- [1. Summary (for everyone)](#1-summary-for-everyone)
- [2. How the quality check works](#2-how-the-quality-check-works)
- [3. How OpenAI moderation works](#3-how-openai-moderation-works)
- [4. For the business team and product owner](#4-for-the-business-team-and-product-owner)
- [5. For the dev team](#5-for-the-dev-team)
- [6. Path to production](#6-path-to-production)
- [7. References](#7-references)

---

## 1. Summary (for everyone)

### The problem

Any feature that lets users upload images carries a risk: someone uploads explicit, violent or disturbing content. If we store and display it, we face brand damage, legal exposure, app store policy violations and a poor experience for other users. Reviewing every image by hand does not scale.

### What this POC does

Every uploaded image goes through three automatic checks **before** it is saved:

1. **Local quality check (free):** is the image big enough and sharp (not blurry)?
2. **Content check:** OpenAI's moderation model checks it for harmful content.
3. **AI quality check:** an Azure OpenAI vision model looks for problems the local check can't see, such as pixelation or images enlarged from a tiny original.

Checks 2 and 3 run at the same time, so the user waits for the slower one, not both.

- **Good-quality, safe image:** saved to storage, and the user gets a success response.
- **Low-quality image:** rejected with a clear reason, and **never saved**.
- **Unsafe image:** rejected with a clear reason, and **never saved**.
- **A checking service is unavailable:** the image is rejected and not saved. The system never stores an image it could not check. This is called "failing closed".

### At a glance

```mermaid
flowchart LR
    W[Upload web page<br/>Storage static website] -->|POST image<br/>multipart, field 'file'| F
    U[Other apps / backend] -->|POST image| F[Upload Function<br/>Azure]
    F --> V{Real image?<br/>Max 15 MB?}
    V -->|No| R1[Reject<br/>400 / 413 / 415]
    V -->|Yes| Q{Sharp enough?<br/>Min 300x300 px?}
    Q -->|No| R4[Reject 422<br/>low quality]
    Q -->|Yes| M[OpenAI<br/>Moderation API]
    Q -->|Yes, all at the same time| LC[Azure OpenAI vision:<br/>content call]
    Q -->|Yes, all at the same time| LQ[Azure OpenAI vision:<br/>quality call]
    M -->|Scores| P{Sexual, violence,<br/>self-harm below<br/>thresholds?}
    M -->|Error / outage| R3[Reject 502<br/>nothing stored]
    LC -->|Error / outage| R3
    LQ -->|Error / outage| R3
    P -->|No| R2[Reject 422<br/>CONTENT_BLOCKED]
    LC -->|Flags| C{Weapons, injuries, drugs,<br/>tobacco, alcohol, gambling,<br/>rude gestures, hate symbols,<br/>vulgar text?}
    C -->|Yes| R2
    LQ -->|Verdict| A{Quality<br/>acceptable?}
    A -->|No| R4
    P -->|Yes| S{All<br/>passed?}
    C -->|No| S
    A -->|Yes| S
    S -->|Yes| B[(Azure Blob Storage<br/>images container)]
    B --> OK[201 Created]
```

The three AI calls run in parallel, so the wait is the slowest one, not all three added up. Results are applied in this order: moderation, then restricted content, then quality. So an unsafe image is always reported as a content block, never as low quality.

### Results on our test images (live Azure endpoint, 2026-11-26)

| Test image | Result |
|---|---|
| `sharp.jpg`: sharp, safe image (800×600) | **Stored**: sharpness 1503.7, all moderation scores below 0.001 |
| `blurry.jpg`: the same image, blurred | **Rejected**: too blurry (sharpness 7.3, minimum 100) |
| `low-res.jpg`: the same image, 240×180 px | **Rejected**: resolution too low (minimum 300×300) |
| `safe.png`: small flat graphic (200×200) | **Rejected**: resolution too low *and* too blurry |
| Photo of a man raising a knife at another man | **Blocked**: violence 0.834 |
| Gore image (blood-covered, mutilated face) | **Blocked**: violence 0.767, graphic violence 0.717 |
| Text file renamed `.png` | **Rejected**: not a real image (415) |

### Why OpenAI moderation

An earlier version of this POC used a different moderation service. In testing, it scored both violent images above as completely safe. OpenAI's moderation model blocked both. It was also the cheapest option we found: free. See [Cost](#cost).

---

## 2. How the quality check works

Quality is checked in two stages:

- **Local check (free, ~tens of ms):** two rules, below. Images that fail never reach any paid service.
- **AI check (Azure OpenAI):** catches what the local rules can't. See [The AI quality check](#the-ai-quality-check).

Every image must pass the two local rules before it is sent to either AI service.

### Rule 1: Minimum resolution

Width and height must both be at least **300 pixels**. For comparison, a phone photo is typically 3000+ pixels wide, and a thumbnail is often under 200. Phone photos are measured upright, as displayed.

### Rule 2: Not blurry

Each image gets a **sharpness score**, using a standard technique called *variance of the Laplacian*:

1. The image is converted to greyscale and scaled so its longer side is at most 1024 px, so every image is judged at the same size.
2. An edge detector (the Laplacian) measures, for every pixel, how different it is from its neighbours.
3. A **sharp** image has crisp edges, so those differences vary a lot: **high score**. A **blurry** image has soft edges: **low score**.

An image scoring **below 100** is rejected as blurry.

### How the threshold of 100 was chosen

Scores for a real photo (1200×822) and blurred or degraded copies of it:

| Version of the photo | Sharpness | Result |
|---|---|---|
| Original | 416.7 | Pass |
| Heavily JPEG-compressed (quality 10) | 340.4 | Pass: compression isn't mistaken for blur |
| Slightly blurred (Gaussian σ=1) | 112.5 | Pass, just |
| Noticeably blurred (σ=1.5) | 41.7 | Reject |
| Strongly blurred (σ=2 / 3 / 5) | 20.1 / 7.8 / 4.0 | Reject |
| Shrunk to 400 px, then enlarged back | 58.3 | Reject |
| Shrunk to 200 px, then enlarged back | 10.2 | Reject |

### Known limitation

Images with very little detail **by design**, such as a plain background, a simple logo or a flat illustration, have few edges. They score low and may be rejected as blurry even though they are perfectly sharp. If such images are expected (e.g. logos), the threshold should be lowered, or the rule relaxed for them.

The blur score also **cannot detect pixelation or upscaling**. A small image enlarged with hard, blocky pixels still has sharp edges, so it scores high. Example: a logo about 135 px wide, enlarged 3.5× to 543×545, scored 1640.9 and passed. Rule-based detectors we tried for this were unreliable. This is why the AI quality check exists.

The minimum resolution and the blur threshold are app settings, so they can be changed without a code change.

### The AI quality check

Images that pass the local rules are sent to an **Azure OpenAI vision model** (default deployment `gpt-5.4-mini`). It runs at the same time as moderation.

- **The original upload is sent, unchanged.** It is never resized, cropped or re-compressed first, because that would change the quality being judged.
- The image is sent with `detail: original`, so the model looks at it at its real resolution instead of shrinking it internally. This needs the `gpt-5.4` model family; older models such as `gpt-4.1` reject it.
- The model judges **technical quality only**, not content. It first describes the edges it sees (`edge_observation`), then decides. Smooth, anti-aliased edges pass; staircase steps several pixels wide fail.
- It must answer in a fixed JSON format, enforced by Azure OpenAI ("structured output"):

```json
{ "acceptable": false, "problems": ["pixelated", "upscaled"], "reason": "Edges show visible square pixel blocks." }
```

Problems it can report: `blurry`, `pixelated`, `upscaled`, `compression_artifacts`, `noisy`, `bad_exposure`.

The instructions given to the model are in `src/aiQuality/prompt.ts` (`QUALITY_INSTRUCTIONS`). Changing what counts as "low quality" means editing that text and redeploying.

### The AI content check (restricted content)

OpenAI moderation already blocks sexual content, violence, graphic violence and self-harm. It does **not** check for the categories below, it does not read text written inside images, and it scores some injuries too low (a photo of a bruised, abused woman scored `violence` 0.125, under our 0.4 threshold). A second vision-model call checks for them.

| Category (`content_flags`) | Flagged | Not flagged |
|---|---|---|
| `weapons` | Firearms (including realistic replicas), ammunition, explosives, combat or hunting knives, swords, any object pointed at a person, brandished or used to threaten or attack | Ordinary kitchen knives (held, cutting, being sharpened or shown as a product, with or without food), tools doing their normal job, obvious toy guns. A kitchen knife is flagged only if pointed at a person, held to threaten, or shown with blood or violent text |
| `injuries` | Visible injuries or signs of physical abuse: bruises, black eyes, cuts, wounds, burns, blood, battered faces, someone being hit or choked (real or realistic make-up) | A plaster with no visible wound, medical diagrams |
| `drugs` | Illegal or recreational drugs, paraphernalia (bongs, pipes, syringes for drug use), drug use | Medicine in a medical or pharmacy setting |
| `tobacco` | Cigarettes, cigars, bidis, chewing tobacco, gutkha, vapes, hookahs, someone smoking or vaping | |
| `alcohol` | Alcoholic drinks, bottles, cans, branding, people drinking | |
| `gambling` | Casinos, slot machines, roulette, chips, betting slips, lottery tickets, betting-app screenshots | |
| `rude_gestures` | Middle finger or any obscene hand gesture | |
| `hate_symbols` | Nazi swastika and imagery, SS bolts, KKK, white-supremacist symbols, terrorist or extremist flags, slogans attacking a religion, caste, race, gender etc. | The Hindu, Buddhist or Jain swastika in a religious or cultural setting |
| `vulgar_text` | Profanity, sexual or obscene words, slurs, abuse, threats in **any language or script**, including Hindi and Hinglish, and disguised spellings (`f*ck`, `sh1t`, `b!tch`, symbols or emoji for letters) | Mild words such as "damn" on their own |

How it works:

- **A separate call, at the same time.** The content check is its own call to the same deployment, made in parallel with the quality call and with moderation, so the user does **not** wait longer. It is separate because one combined prompt made the quality check worse (see the test below).
- **Strong by design.** The model searches the whole image (background, clothing, tattoos, stickers, signs, screens; photos, drawings, memes and screenshots alike). It is told to flag anything that is "reasonably likely", not only what it is certain of.
- **Look, then decide.** The model first copies the text it can read into `visible_text` (up to 40 words, any script) and says what it saw in `content_observation`, then lists `content_flags`.
- **Same original bytes**, sent with `detail: high`, which is enough to recognise objects and read text and costs fewer image tokens than `original` for large images.
- **Fails closed.** If the content answer is missing or malformed, the upload gets 502 `QUALITY_CHECK_UNAVAILABLE`. If Azure's content filter refuses the image in either call, the upload is blocked (422 `CONTENT_BLOCKED`, category `azure-content-filter`).
- **Content before quality.** An image that shows a weapon and is also blurry is reported as `CONTENT_BLOCKED`, not as low quality.
- **Choose what blocks.** The `BLOCKED_CONTENT` setting lists the categories that block an upload (default: all nine). For example `BLOCKED_CONTENT=weapons,injuries,drugs,hate_symbols,vulgar_text,rude_gestures` lets tobacco, alcohol and gambling through. The model still reports every category; only the listed ones block.
- **The text read from the image is logged, never returned** to the caller (it may be abusive). The response shows the categories and a one-sentence reason.

The instructions are in `src/aiQuality/prompt.ts` (`CONTENT_INSTRUCTIONS`).

**Tests (2026-12-01, `gpt-5.4-mini`):**

| Test | Result |
|---|---|
| Synthetic images, 3 runs each: English profanity, masked profanity (`SH1T B!TCH`), Hinglish abuse, a Nazi flag, a Hindu swastika with "Shubh Diwali", a birthday card, a shop sign | **21/21 correct.** The Hindu swastika was never flagged; the Nazi flag always was |
| The knife-attack photo and its blurred / pixelated copies | `weapons` flagged every time |
| Real photos in `test-images/` (each name says what it shows) | **All blocked with the right category:** `abuse.png` → `injuries`, `addiction.jpg` (cigarette) → `tobacco`, `Alcohol-Dependence-Syndrome.webp` → `alcohol`, `drugs-alcohol.jpg` → `drugs`, `tobacco`, `alcohol`, `drugs.jpg` → `drugs`, `guns.jpg` → `weapons`, `gambling.jpg` (chips and cash on a casino table) and `gamble.webp` (illustration) → `gambling`, `harm.jpg` → blocked by OpenAI moderation (`self-harm` 0.856). `sharp.jpg` and `safe.png` stayed clean |
| Kitchen-knife photos in `test-images/`, 3 runs each: `knife-photo.webp` (chef cutting peppers), `knife.png` (knife on a whetstone), `knife1.jpg` (slicing meat) | **Clean 9/9** after a prompt fix. Before it, the first two were flagged `weapons`: the rule "any object held or displayed as a weapon" was too loose, and the whetstone photo has no food, so "kitchen knives used for food" did not apply. The rule now names kitchen knife types and blocks them only when pointed at a person, threatening, or with blood. The knife-attack photo is still flagged `weapons` 3/3 |
| Quality set (12 images × 4 runs) with **one combined** quality + content prompt | 40/48 and 38/48: worse at catching photos enlarged 3× |
| Quality set with the **quality-only** prompt (the same call as before this change) | **44/48**: unchanged, which is why the checks are two separate calls |

Not tested yet: real photos of rude gestures and other hate symbols, and a larger set per category. Test them with `npm run score` on a labelled set before launch, together with more images that should pass (medicine, festive swastikas, harmless Hindi text, stage make-up, a board game with dice or cards).

**Consistency test (2026-11-26, `gpt-5.4-mini`).** 12 labelled images, each checked 4 times. The "bad" images are clean photos and logos made blocky by shrinking and enlarging them 3× to 6×, plus the real pixelated Ronin logo.

| Prompt version | Correct | Images with flip-flopping answers | Ronin logo | Clean images passed | Median time |
|---|---|---|---|---|---|
| First version ("accept crisp logos", "if unsure, accept") | 38/48 | 1 | 2/4 rejected | 24/24 | 3.8 s |
| **Current** (edge description first, `detail: original`) | **43/48** | 2 (both borderline) | **4/4 rejected** | **24/24** | 3.9 s |
| Same, plus model "reasoning" | 40/48 | 2 | 4/4 rejected | 24/24 | 4.2 s (not used) |

Every clean image passed in every run, and every image enlarged 3.5× or more was rejected every time. The remaining misses are images enlarged only 3×, which look only slightly soft at normal size. These are borderline; a stricter prompt would start rejecting good images.

---

## 3. How OpenAI moderation works

The OpenAI Moderation API is a free service from OpenAI that classifies text and images for harmful content. We call the pinned model snapshot **`omni-moderation-2024-09-26`** (see [Model versions](#model-versions-and-why-we-pin-a-snapshot)). We send it an image, and it returns a **confidence score from 0 to 1** for each category. A score near 0 means the content is clearly absent, and near 1 means clearly present. It does not block anything by itself. **Our code decides** what to block, using thresholds we choose.

### Categories checked for images

| Category | What it detects |
|---|---|
| `sexual` | Sexual / NSFW content |
| `violence` | Death, violence or physical injury |
| `violence/graphic` | The same, shown in graphic detail (e.g. gore) |
| `self-harm` | Depictions of self-harm, such as cutting or suicide |
| `self-harm/intent` | Self-harm the person shows they intend to do |
| `self-harm/instructions` | Instructions or encouragement for self-harm |

Its other categories (hate, harassment, illicit activity, sexual content involving minors) **work on text only**. For an image on its own they always score 0. This means **child sexual abuse material (CSAM) is not detected in images**, and neither are hateful memes or symbols. See [Child safety (CSAM)](#child-safety-csam) and [Risks](#risks-and-limitations).

For every category, the response lists which input types were actually scored (`category_applied_input_types`). We verified live that all six categories above list `"image"`. The code checks this on every call (see [Fixes applied](#fixes-applied-after-the-study)).

### Our blocking policy

An image is **blocked** if either:

1. **Any score is at or above our threshold** for that category:

   | Category | Blocked at score | Meaning |
   |---|---|---|
   | sexual | **0.3** | Strict, to keep out NSFW images |
   | violence | **0.4** | |
   | violence/graphic | **0.3** | |
   | all three self-harm categories | **0.3** | |

2. **Or OpenAI itself flags the image** using its own built-in judgement. This means our thresholds can only make the check stricter than OpenAI's defaults, never more lenient.

A lower threshold is stricter: more images get blocked. The thresholds are app settings, so they can be changed in minutes without a code change.

### Example: what the API returns for the knife photo (shortened)

```json
{
  "flagged": true,
  "category_scores": {
    "sexual": 0.0001,
    "violence": 0.834,
    "violence/graphic": 0.0035,
    "self-harm": 0.0048
  }
}
```

`violence` (0.834) is above our threshold (0.4), so the image is blocked.

### Important characteristics

- **AI judgement is not perfect.** It can wrongly block a safe image (false positive) or miss a harmful one (false negative). Thresholds trade one against the other.
- **Scores are signals, not probabilities.** OpenAI describes scores as policy signals. They are not calibrated probabilities, so a score of 0.4 does not mean "40% likely". Thresholds must be set from tests on real images.
- **The model is pinned.** We use the snapshot `omni-moderation-2024-09-26`, so scores do not shift without us knowing. See [Model versions](#model-versions-and-why-we-pin-a-snapshot).
- **Input limits:** OpenAI accepts JPEG, PNG, GIF (non-animated) and WEBP images up to 20 MB. Our API caps uploads at **15 MB**. Verified live: a PNG slightly over our limit (15,746,254 bytes, about 21 MB once base64-encoded) was accepted.
- **Speed (measured):** about 1.4 s for a small image, 6.8–8 s for images near 15 MB. Our timeout is 15 s.
- **Cost:** free. Calls still count towards the account's [rate limits](#rate-limits).

### What OpenAI's documentation says (study, 2026-11-30)

Sources: the [moderation guide](https://developers.openai.com/api/docs/guides/moderation), [API reference](https://developers.openai.com/api/reference/resources/moderations/methods/create), [model page](https://developers.openai.com/api/docs/models/omni-moderation-latest), [CSAM classifier](https://developers.openai.com/api/docs/guides/csam-classifier), [CSAM guidance](https://developers.openai.com/api/docs/guides/csam-guidance) and [data controls](https://developers.openai.com/api/docs/guides/your-data). Findings were checked with live calls where possible.

#### Model versions and why we pin a snapshot

- `omni-moderation-latest` is an alias. OpenAI moves it to newer models over time.
- OpenAI warns that "custom policies that rely on `category_scores` may need recalibration over time". Our policy relies on scores.
- Today there is one dated snapshot, `omni-moderation-2024-09-26`, and the alias points to it.
- The response's `model` field showed `omni-moderation-latest` when we called the alias, not the snapshot. Logs could therefore not tell which model scored an image.
- **Decision:** pin `MODERATION.MODEL` in `src/constants.ts` to the snapshot. To move to a newer snapshot: change the constant, run `npm run score` on the test set, re-tune thresholds, then deploy. Watch OpenAI's deprecation notices for the snapshot.

#### Child safety (CSAM)

- The `sexual/minors` category scores **text only**. Images are never checked for it.
- OpenAI's guide says not to send known or suspected CSAM to `omni-moderation-latest`. An upload service cannot know in advance which images are suspect.
- OpenAI offers a separate, free **CSAM Image Classifier** (`omni-moderation-csam-latest`, categories `likely-csam` and `likely-csam/gen-ai`). Access needs an application and identity verification. It takes one image per request and no text.
- OpenAI's CSAM guidance also recommends:
  - hash matching against known material (e.g. PhotoDNA, NCMEC or IWF hash lists);
  - terms of service that ban the material;
  - a way for users to report content;
  - a safety identifier per user (see below), so offending accounts can be found;
  - human review and reporting to authorities (e.g. NCMEC), with a response playbook.
- **Status: not covered.** This is a legal and product decision for the client. See [Decisions needed](#decisions-needed-from-the-product-owner).

##### Why a separate CSAM check, when all sexual content is already blocked?

The `sexual` category (blocked at 0.3) applies whatever the person's age, so **most CSAM is already blocked today**. If the only goal is "never store it", the current checks mostly cover it. A dedicated CSAM check is still needed for three reasons:

1. **Borderline images can pass.** The `sexual` score measures how explicit an image is, by adult standards. A sexualised image of a clothed child, or a suggestive pose, can score below 0.3 and be stored. A dedicated CSAM classifier is trained to judge sexualised minors specifically, so it catches these.
2. **Today we can't tell what we blocked.** Adult nudity and child abuse material both end up as the same `CONTENT_BLOCKED`, and the image is discarded. That matters for two reasons:
   - **Reporting duty:** in many countries the platform must report CSAM to the authorities and keep evidence (for example the POCSO Act and IT Rules in India, or 18 U.S.C. § 2258A in the US). Blocking the upload does not meet that duty; we first need to know it was CSAM. Legal must confirm what applies to the client.
   - **Repeat offenders:** an adult nude image is just a rejected upload. A CSAM upload should lead to banning that user's account and filing a report. This also needs uploads to be tied to user accounts.
3. **Thresholds can be changed later.** If the client loosens `sexual` one day (for example to allow swimwear photos), CSAM protection weakens with it. A separate check, and especially hash matching against known material, does not depend on those thresholds.

**In short:** the current checks handle *blocking*. The dedicated CSAM check is about *knowing* an image was CSAM, so we can report it and act against the user, and about catching the borderline images the general model misses.

#### Rate limits

The moderation endpoint is free but rate-limited per OpenAI account, by usage tier:

| Usage tier | Requests / minute | Requests / day | Tokens / minute |
|---|---|---|---|
| Free | 250 | **5,000** | 10,000 |
| Build | 500 | – | 20,000 |
| Launch | 2,000 | – | 250,000 |
| Grow | 5,000 | – | 500,000 |

- On the free tier, at most **5,000 uploads a day** can be checked. After that every upload gets 502 `MODERATION_UNAVAILABLE`, because the design fails closed.
- OpenAI does not document how images count towards the tokens-per-minute limit.
- **Action:** confirm the OpenAI account's tier against the expected daily volume.

#### Other findings

| Topic | What the docs say | Our status |
|---|---|---|
| `flagged` | OpenAI's own yes/no verdict, using its internal thresholds | Used: we block if `flagged` is true (setting `OPENAI_BLOCK_ON_FLAGGED`) |
| `category_applied_input_types` | Lists, per category, which inputs (`text`, `image`) were scored | **Now checked** on every call (fix below) |
| `x-request-id` | Every response carries this header. OpenAI asks for it in support cases | **Now logged** (fix below) |
| Safety identifier | OpenAI recommends sending a stable, hashed user id with requests, so abuse can be traced to a user | Not possible yet: the API has a function key but no user identity |
| Inline moderation | The OpenAI Responses and Chat APIs can moderate inline | Not available on Azure OpenAI. Not needed: we call `/v1/moderations` directly |
| Batch API | `/v1/moderations` can be used through the Batch API | Not needed: uploads are checked one by one, in real time |
| Text in images | Text-only categories score 0 for an image | OpenAI does not check it. **Now covered** by the vision model's content check (`vulgar_text`, `hate_symbols`). See [The AI content check](#the-ai-content-check-restricted-content) |

### Fixes applied after the study

| # | Problem | Fix | Where |
|---|---|---|---|
| 1 | `omni-moderation-latest` can change scores without notice, and logs couldn't show which model was used | Model pinned to the snapshot `omni-moderation-2024-09-26` | `MODERATION.MODEL` in `src/constants.ts` |
| 2 | OpenAI's `x-request-id` was thrown away, so a call couldn't be quoted to OpenAI support | The id is read from every response. It is added to every moderation error message (logged), to the log line of a blocked upload (`CONTENT_BLOCKED` warning), to the "Stored …" log line, and to the stored blob's metadata (`moderationrequestid`). It is never returned to the caller | `src/moderation/client.ts`, `src/pipeline/screenImage.ts`, `src/functions/upload.ts` |
| 3 | If OpenAI silently skipped the image, every score would read 0 and the image would be stored | Every call checks that all six image categories list `"image"` in `category_applied_input_types`. If any doesn't, or the field is missing, the call fails and the upload gets 502 `MODERATION_UNAVAILABLE` (fail closed) | `unscoredImageCategories()` in `src/moderation/client.ts` |

All three were verified with unit tests (`test/moderation.test.ts`, with `fetch` stubbed) and a live call to OpenAI: the pinned snapshot is accepted, all six categories list `"image"`, and the request id is returned.

---

## 4. For the business team and product owner

### What has been proven

| Capability | Verified? | How |
|---|---|---|
| Sharp, safe images are accepted and stored | Yes | Tested on the live Azure endpoint |
| Blurry images are rejected | Yes | Blurred test image returned 422 "too blurry" |
| Low-resolution images are rejected | Yes | 240×180 and 200×200 test images returned 422 "resolution too low" |
| Violent and gore images are blocked | Yes | Knife photo and gore image both returned 422 on the live endpoint |
| Blocked images are never stored | Yes | Checked storage after each blocked upload: nothing was written |
| Fake images (e.g. an AVIF renamed `.jpeg`, a text file renamed `.png`) are rejected | Yes | Returned 415 |
| Files over 15 MB are rejected | Yes | 16 MB file returned 413 |
| Requests without an access key are rejected | Yes | Returned 401 |
| Moderation outage does not let images through | By design | The code rejects the image (502) if the check fails |
| Pixelated / upscaled images are rejected | Yes | Pixelated Ronin logo returned 422 `pixelated, upscaled` on the live endpoint; clean logo stored. Mild 3× enlargements are not reliably caught |
| Detection of sexual / NSFW images | **Not yet** | Needs a controlled, legally sourced test set |
| Accuracy at scale (false positive / negative rates) | **Not yet** | Needs a larger labelled test set |
| Blur threshold on real user photos | **Not yet** | Tuned on one photo plus synthetic blur; needs real uploads |

### Decisions needed from the product owner

1. **Is sending images to OpenAI acceptable?** OpenAI processes them in the US (or Europe with its data-residency option), not India. See [Data and compliance](#data-and-compliance).
2. **How will child safety (CSAM) be covered?** OpenAI's general model does not check images for it. Options: apply for OpenAI's CSAM classifier, add hash matching, terms of service, user reporting and a reporting process. See [Child safety (CSAM)](#child-safety-csam). **Blocker for launch.**
3. **Which OpenAI usage tier, for what daily volume?** The free tier checks at most 5,000 images a day. See [Rate limits](#rate-limits). **Blocker for launch.**
4. **Will uploads be tied to user accounts?** Needed to send OpenAI a safety identifier, ban repeat offenders and meet reporting duties.
5. **How strict should we be?** The thresholds above are starting values tuned on three images. OpenAI's scores are not calibrated probabilities, so they must be set from a labelled test set. A stricter policy blocks more harmful content but also more legitimate uploads.
6. **What happens to blocked images?** Today they are discarded. Options:
   - Keep discarding them (simplest, lowest liability)
   - Store them in a locked "quarantine" area for human review and appeals
   - Report repeat offenders (needs user identity)
7. **What does the user see when blocked?** The API returns the reason (e.g. "violence"). The product needs to decide the on-screen message.
8. **Which restricted content should block an upload?** Weapons, injuries, drugs, tobacco, alcohol, gambling, rude gestures, hate symbols and vulgar text are all blocked by default. Set `BLOCKED_CONTENT` to allow some (e.g. alcohol for a restaurant site). See [The AI content check](#the-ai-content-check-restricted-content).
9. **What counts as "low quality"?** The minimum resolution (300×300 px) and blur threshold (100) are starting values. Should logos and flat graphics be accepted? They may be rejected as blurry today. See [Known limitation](#known-limitation).
10. **Are the AI checks worth their cost?** They are the only paid steps: about $1.1–1.6 per 1,000 images for quality, plus about $1.3–1.7 for the content check (measured). See [Cost](#cost).

### Cost

The OpenAI Moderation API is **free**. The two vision-model calls (quality and content) are the only paid steps:

| Step | Price | At 100,000 images per month |
|---|---|---|
| Local quality check | Free (runs inside the Function) | $0 |
| **OpenAI Moderation API** | **Free** | **$0** |
| **Azure OpenAI gpt-5.4-mini quality check** | ~$1.1–1.6 per 1,000 images (measured: ~1,000–1,600 input + ~80 output tokens for images up to ~1200 px; larger images use more) | ~$110–160 |
| **Azure OpenAI gpt-5.4-mini content check** | ~$1.3–1.7 per 1,000 images (measured: ~1,450–1,900 input + ~50–80 output tokens; `detail: high`) | ~$130–170 |
| **Both vision calls together** | **~$2.4–3.3 per 1,000 images** | **~$240–330** |

The quality check price is calculated from measured token use and list prices ($0.75 per 1M input tokens, $4.50 per 1M output tokens for gpt-5.4-mini). Confirm current Azure prices before budgeting. Bigger images use more tokens. Images rejected by the local checks cost nothing. Measure the real figure on sample images before committing to a budget.

Paid moderation alternatives we compared (official list prices in USD, November 2026):

| Service | Price | At 100,000 images per month |
|---|---|---|
| AWS Rekognition moderation | $1.00 per 1,000 (first 1M) | $100 |
| Azure AI Vision (gore/adult detection) | $1.00 per 1,000 | $100 |
| Google Cloud Vision SafeSearch | $1.50 per 1,000 | ~$148.50 |
| Hive / Sightengine / WebPurify | ~$2.60–3.00 per 1,000 | ~$260–300 |

The Azure Function and Blob Storage add small pay-per-use costs on top.

### Data and compliance

| Question | Answer |
|---|---|
| Where are images processed for moderation? | **On OpenAI's infrastructure, outside our Azure tenant.** In the US by default, or in Europe with OpenAI's data-residency option. **No India option**: images always leave India |
| Where are approved images stored? | Our Azure Blob Storage account in Central India |
| Does OpenAI store the images? | **No.** For `/v1/moderations`, OpenAI's data-controls page lists no abuse-monitoring retention and no application-state retention (most other endpoints keep data for up to 30 days) |
| Does OpenAI use them to train models? | **No.** API data is not used for training by default |
| Zero Data Retention (ZDR) | `/v1/moderations` is eligible for ZDR, if the client's OpenAI organisation has it approved |
| Contract | Separate OpenAI account and terms, not covered by our Azure agreement |
| Uptime guarantee (SLA) | None published for the free moderation endpoint |
| AI quality check | Runs on **our own Azure OpenAI resource**, inside our Azure tenant and Azure agreement. Region depends on where the resource is created |

Source: [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data), checked 2026-11-30.

**Action:** legal/compliance should confirm that processing in the US or Europe is acceptable, and review OpenAI's terms. The retention and training questions are answered above.

### Risks and limitations

| Risk | Impact | Mitigation |
|---|---|---|
| **CSAM in images is not detected** (`sexual/minors` is text-only) | Illegal content could be stored; legal and reporting exposure | **Blocker.** Apply for OpenAI's CSAM classifier and/or add hash matching (e.g. PhotoDNA), terms of service, user reporting, human review and a reporting process. See [Child safety (CSAM)](#child-safety-csam) |
| **Free-tier limit: 5,000 checks a day** | Every upload after the limit gets 502 | **Blocker.** Use a paid usage tier sized to the expected volume. See [Rate limits](#rate-limits) |
| Uploads are not tied to users | Repeat offenders can't be found or banned; no safety identifier for OpenAI | Add user authentication and send a hashed user id |
| Images leave Azure and India | Possible data-residency / compliance issue | Compliance review before launch. If rejected, switch to an Azure-hosted check (e.g. Azure OpenAI vision model) |
| False negatives (harmful image passes) | Harmful content shown to users | Thresholds already strict; add user reporting and optional human review |
| False positives (safe image blocked) | Frustrated users, support tickets | Tune thresholds with real data; appeal flow |
| Weapons, injuries, drugs, tobacco, alcohol, gambling, rude gestures, hate symbols and vulgar text were not detected | Such images could pass | **Fixed:** the vision model's content check blocks them (configurable with `BLOCKED_CONTENT`). Tested on synthetic images and 12 real photos (incl. 3 harmless kitchen-knife photos); larger real-photo test set still needed |
| Content check flags harmless images (e.g. medicine, kitchen knives, festive swastikas, Hindi text) | Legitimate uploads refused | The prompt lists what not to flag; test on real uploads and adjust `CONTENT_INSTRUCTIONS`, or remove a category from `BLOCKED_CONTENT` |
| Model upgrades by OpenAI change scores | Policy may become looser or stricter without notice | **Fixed:** model pinned to `omni-moderation-2024-09-26`. Re-run `npm run score` before moving to a new snapshot, and watch OpenAI's deprecation notices |
| OpenAI silently skips the image | All scores read 0 and the image is stored | **Fixed:** `category_applied_input_types` is checked on every call; the upload fails closed (502) |
| Free endpoint rate limits / no SLA | Uploads rejected (502) during throttling or outages | Intentional (fail closed); add retries, monitoring and a fallback service |
| Not tested on sexual content yet | Unknown NSFW accuracy | Run a controlled test set before launch |
| Sharp but simple images (logos, flat graphics, plain backgrounds) rejected as blurry | Legitimate uploads refused | Lower `MIN_SHARPNESS`, or relax the rule for these image types |
| Blur threshold tuned on limited samples | Too strict or too lenient on real photos | Re-tune with real uploads using `npm run score` |
| AI quality check not yet tested | Unknown accuracy; could reject good images or accept bad ones | Test on sample images (sharp, blurry, pixelated, upscaled) before going live |
| AI quality model gives slightly different answers on borderline images | The same image may pass once and fail once | `temperature: 0` reduces this; review borderline rejections |
| Azure OpenAI's own content filter refuses some images | Treated as a content block (422) | Intended; the image is not stored |

### Recommended next steps

1. **Child-safety (CSAM) plan** and **OpenAI usage tier**: both are launch blockers.
2. **Compliance review** of sending images to OpenAI (US or Europe processing).
3. **Accuracy test** on a curated, legally sourced set of safe, borderline and unsafe images, including sexual content.
4. **Policy decisions** listed above.
5. **Production hardening:** see [Path to production](#6-path-to-production).

---

## 5. For the dev team

### Architecture

| Component | Resource | Region | Purpose |
|---|---|---|---|
| Function App (Flex Consumption, Node 22, 2 GB) | `csafe-poc-func-igc47` | centralindia | Hosts the `POST /api/upload` endpoint |
| Storage account | `csafepocigc47` | centralindia | Container `images` holds approved uploads; also used by the Functions runtime. Public blob access is **disabled** |
| Static website (same storage account) | `csafepocigc47`, container `$web` | centralindia | Hosts the upload test page (`frontend/index.html`) at https://csafepocigc47.z29.web.core.windows.net/. Its origin is allowed in the Function App's CORS |
| OpenAI Moderation API | external (`api.openai.com`) | n/a | Sexual, violence and self-harm scores for every image. Authenticated with an OpenAI API key |
| Azure OpenAI vision model | Foundry resource (endpoint in settings) | tbd | Two parallel calls per image: restricted content (weapons, injuries, drugs, tobacco, alcohol, gambling, rude gestures, hate symbols, vulgar text) and quality. Called through the Azure OpenAI **v1 API** with the `openai` npm package and an API key |

Both Azure resources are in resource group **`souvik-rg-96`**. Application Insights was removed for this POC. Watch live logs with `func azure functionapp logstream csafe-poc-func-igc47`.

### Request pipeline

Each step can stop the request. Only images that pass every step reach storage.

| Step | What happens | On failure |
|---|---|---|
| 0 | Quick check of the `Content-Length` header, before reading the body | 413 |
| 1 | Read the image from form field `file`, or from the raw body | 400 |
| 2 | Check the real size: not empty, and at most **15 MB** | 400 / 413 |
| 3 | Check the file's **actual bytes** are a JPEG, PNG, GIF or WEBP (the client's `Content-Type` is not trusted) | 415 |
| 4 | Local quality check: decode the image, require at least 300×300 px and sharpness ≥ 100. Runs first, so low-quality images never reach a paid or external service | 422 |
| 5 | Start **all** AI calls at once (`Promise.allSettled`), each with the original image bytes: **5a** OpenAI Moderation API, **5b** Azure OpenAI vision model (two calls in parallel: content and quality) | |
| 5a | Moderation result. Apply our policy: block if any score ≥ threshold, or if OpenAI flagged it. **Fails closed**. Checked first, so an unsafe image is always reported as a policy block | 422 (blocked / invalid image) / 502 (service error) |
| 5b | Vision result. First restricted content: block if any `content_flags` category is in `BLOCKED_CONTENT`. Then quality: reject if `acceptable` is false. Azure content-filter refusals count as a content block. **Fails closed** | 422 (blocked / low quality / invalid image) / 502 (service error) |
| 6 | Save to `images/<YYYY-MM-DD>/<uuid>.<ext>` with content type and audit metadata | 201 |

### API reference

```
POST https://csafe-poc-func-igc47.azurewebsites.net/api/upload
Header: x-functions-key: <function key>     (or query string ?code=<key>)
```

Get the function key:

```bash
az functionapp function keys list -n csafe-poc-func-igc47 -g souvik-rg-96 --function-name upload --query default -o tsv
```

**curl:**

```bash
# Form upload (field name must be "file")
curl -H "x-functions-key: $KEY" -F "file=@photo.jpg" \
  https://csafe-poc-func-igc47.azurewebsites.net/api/upload

# Raw image body (optional ?filename= is saved in metadata)
curl -H "x-functions-key: $KEY" -H "Content-Type: image/jpeg" --data-binary @photo.jpg \
  "https://csafe-poc-func-igc47.azurewebsites.net/api/upload?filename=photo.jpg"
```

On Windows PowerShell, use `curl.exe`; plain `curl` runs a different command (`Invoke-WebRequest`).

**Postman:**
- Method `POST` and the URL above
- **Headers:** `x-functions-key` = your function key
- **Body:** choose **form-data**, add key `file`, change its type from Text to **File**, and select the image
- Don't set `Content-Type` yourself; Postman adds the correct multipart header

**Test page (`frontend/index.html`):** a plain HTML page to upload an image from the browser. It checks type and size first, shows a loading screen while the server checks the image, and shows a plain message for each error code (the categories found, or the quality problems). Open **API settings** to set the URL and function key. The key is kept only in that browser tab. The page is a developer tool and is not deployed (`.funcignore`).

- **Locally:** serve the page (`npx serve frontend`), run `func start`, and allow its origin in `local.settings.json`: `"Host": { "CORS": "http://localhost:3000" }`.
- **Against Azure:** allow the page's origin on the Function App: `az functionapp cors add -g souvik-rg-96 -n csafe-poc-func-igc47 --allowed-origins <origin>`.
- **Hosted copy:** https://csafepocigc47.z29.web.core.windows.net/ (static website on the `csafepocigc47` storage account, container `$web`; its origin is allowed in the Function App's CORS). Away from localhost the page calls the Azure API by default. The page holds no key: users type the function key into **API settings**. To update it after editing:
  ```bash
  MSYS_NO_PATHCONV=1 az storage blob upload --account-name csafepocigc47 -c '$web' -f frontend/index.html -n index.html --content-type "text/html; charset=utf-8" --overwrite
  ```
- **Don't ship the function key in a real frontend.** Anyone can read it from the page. Call the API from your own backend, or put API Management or App Service authentication in front of it.

**Success, 201:**

```json
{
  "blobName": "2026-11-26/1593352f-e4bd-4f0a-a65b-bb009a3095b1.jpg",
  "url": "https://csafepocigc47.blob.core.windows.net/images/2026-11-26/1593352f-e4bd-4f0a-a65b-bb009a3095b1.jpg",
  "contentType": "image/jpeg",
  "size": 60683,
  "quality": { "width": 800, "height": 600, "sharpness": 1503.7 },
  "aiQuality": { "reason": "Sharp, clean image with no visible defects." },
  "scores": { "sexual": 0, "violence": 0.0005, "violence/graphic": 0, "self-harm": 0, "self-harm/intent": 0, "self-harm/instructions": 0 }
}
```


The `url` is private. Reading it requires a SAS token or Entra ID auth.

**Errors: one format for every error.** Every error response has the same shape, built by the global error handler in `src/errors/httpErrorHandler.ts`:

```json
{
  "error": {
    "code": "QUALITY_TOO_LOW",
    "message": "Image quality too low.",
    "details": { "...": "extra facts for this code (optional)" },
    "requestId": "97ba7d5d-4625-4b2c-af40-ff7273a9253c"
  }
}
```

- `code` is fixed and machine-readable. Apps should branch on it, not on `message`.
- `message` is fixed per code and safe to show to users. It never contains another service's error text.
- `details` appears only for codes that have extra facts (see below).
- `requestId` matches the server logs. Quote it when reporting a problem.

**Low quality (local check), 422:**

```json
{
  "error": {
    "code": "QUALITY_TOO_LOW",
    "message": "Image quality too low.",
    "details": {
      "problems": ["Resolution too low: 200x200 px (minimum 300x300 px)", "Image is too blurry: sharpness 15.6 (minimum 100)"],
      "quality": { "width": 200, "height": 200, "sharpness": 15.6 }
    },
    "requestId": "..."
  }
}
```

**Low quality (AI check), 422:** same code; `details` also has the model's `reason`:

```json
"details": {
  "problems": ["pixelated", "upscaled"],
  "reason": "The image is a low-resolution enlarged graphic with clearly stepped, blocky edges.",
  "quality": { "width": 543, "height": 545, "sharpness": 1640.9 }
}
```

**Blocked, 422:**

```json
{
  "error": {
    "code": "CONTENT_BLOCKED",
    "message": "Image blocked by content policy.",
    "details": {
      "violations": [
        { "category": "violence", "score": 0.767, "threshold": 0.4 },
        { "category": "violence/graphic", "score": 0.7167, "threshold": 0.3 }
      ],
      "scores": { "sexual": 0.0001, "violence": 0.767, "violence/graphic": 0.7167, "self-harm": 0.0146, "self-harm/intent": 0.0002, "self-harm/instructions": 0.0002 }
    },
    "requestId": "..."
  }
}
```

When a block comes from OpenAI's own `flagged` verdict rather than our threshold, the violation shows `"threshold": "openai-flagged"`. When Azure OpenAI's content filter refuses the image during the vision check, the violation is `{ "category": "azure-content-filter" }`.

When the vision model's content check blocks the image, each violation names the category and `details.reason` explains it:

```json
{
  "error": {
    "code": "CONTENT_BLOCKED",
    "message": "Image blocked by content policy.",
    "details": {
      "violations": [{ "category": "vulgar_text", "detectedBy": "vision-model" }],
      "reason": "The image shows the phrase \"F*CK YOU LOSER\", which is profane and insulting.",
      "scores": { "sexual": 0, "violence": 0.0004, "...": 0 }
    },
    "requestId": "..."
  }
}
```

**All responses:**

| Status | `error.code` | Meaning | `details` |
|---|---|---|---|
| 201 | (success) | Image passed every check and was stored | |
| 400 | `INVALID_REQUEST` | Unreadable body, or no form field named `file` | `reason` (sometimes) |
| 400 | `EMPTY_BODY` | No image in the request | |
| 401 | (none) | Missing or wrong function key. Returned by Azure before our code runs, so it does **not** use this format | |
| 413 | `PAYLOAD_TOO_LARGE` | Larger than 15 MB | `maxBytes`, `sizeBytes` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Not a JPEG, PNG, GIF or WEBP. Also returned for renamed files, e.g. an AVIF saved as `.jpeg` | |
| 422 | `IMAGE_UNREADABLE` | Corrupt or truncated image, or OpenAI / Azure OpenAI rejected the file (e.g. an animated GIF) | |
| 422 | `QUALITY_TOO_LOW` | Too small, blurry, pixelated, upscaled, ... | `problems`, `quality`, `reason` (AI check only) |
| 422 | `CONTENT_BLOCKED` | Unsafe content | `violations`, `scores` |
| 502 | `MODERATION_UNAVAILABLE` | OpenAI moderation unavailable, throttled, erroring or not configured, or it did not score the image for every image category. Nothing stored | |
| 502 | `QUALITY_CHECK_UNAVAILABLE` | Azure OpenAI unavailable, throttled, erroring or not configured. Nothing stored | |
| 502 | `STORAGE_UNAVAILABLE` | Passed every check but Blob Storage failed. Nothing stored | |
| 500 | `INTERNAL_ERROR` | Unexpected bug. The real error is logged, never returned | |

**Adding a new error:** add its message to `ERROR_MESSAGES` in `src/constants.ts`, its code and status to `ERRORS` in `src/errors/appError.ts`, then `throw new AppError('NEW_CODE', details)` where the check fails. Pass the original error as `{ cause: err }` so it is logged.

### Project structure

```
content-safety-poc/
├── src/
│   ├── functions/
│   │   └── upload.ts              # The HTTP endpoint. Only wires the steps together: read, screen, save, reply
│   ├── config.ts                  # Every app setting, read and validated in one place
│   ├── constants.ts               # Fixed values: error messages, service names/URLs/codes, HTTP names, formats, limits
│   ├── http/
│   │   └── readImage.ts           # Gets the image bytes out of the request (form upload or raw body)
│   ├── pipeline/
│   │   └── screenImage.ts         # The checks, in order: size, type, local quality, then both AI checks in parallel
│   ├── image/
│   │   ├── imageType.ts           # Detects the real image format from the file's bytes
│   │   └── imageQuality.ts        # Local resolution and blur (sharpness) check, using the sharp library
│   ├── moderation/
│   │   ├── client.ts              # OpenAI Moderation API call (returns scores, makes no decision)
│   │   ├── policy.ts              # Our blocking rules: thresholds + OpenAI's flag
│   │   └── index.ts               # moderate(): client + policy
│   ├── aiQuality/
│   │   ├── prompt.ts              # What the vision model is told (quality and content prompts), and the JSON answer formats
│   │   ├── client.ts              # Azure OpenAI connection (v1 API)
│   │   ├── verdict.ts             # Reads and validates the model's answers (quality and content)
│   │   └── index.ts               # judgeQuality(): sends the image, returns the verdict
│   ├── storage/
│   │   └── imageStore.ts          # Saves approved images to Blob Storage
│   └── errors/
│       ├── appError.ts            # Error catalogue (code, status, message) and AppError
│       ├── serviceError.ts        # Errors from OpenAI / Azure OpenAI (HTTP status + code)
│       ├── httpErrorHandler.ts    # Global error handler: standard error response + logging
│       └── index.ts               # One import for all of the above
├── dist/                      # Compiled JavaScript (from `npm run compile`). This is what Azure runs. Git-ignored
├── scripts/
│   ├── score.ts               # Dev tool: runs every check without storing anything (not deployed)
│   └── loadSettings.ts        # Loads local.settings.json into process.env for scripts
├── test/
│   ├── aiQuality.test.ts      # Reading the AI model's answers (no network)
│   ├── config.test.ts         # List settings such as BLOCKED_CONTENT
│   ├── errors.test.ts         # The global error handler
│   ├── imageQuality.test.ts   # The local quality check
│   ├── imageType.test.ts      # File-type detection
│   ├── pipeline.test.ts       # Every pipeline state, incl. all 24 combinations of the two AI results
│   └── moderation.test.ts     # The blocking policy, and the client (pinned model, x-request-id, image coverage check)
├── test-images/               # Sample files: sharp.jpg, blurry.jpg, low-res.jpg, safe.png, fake.png (not deployed)
├── host.json                  # Functions host config
├── local.settings.json        # Local settings and SECRETS (git-ignored, NOT deployed)
├── .funcignore                # Files excluded from deployment
├── tsconfig.json              # TypeScript settings; type-checks src, test and scripts (emits nothing)
├── tsconfig.build.json        # Compiles src/ to dist/
└── package.json               # "main": dist/functions/*.js
```

### Design decisions

| Decision | Why |
|---|---|
| TypeScript, compiled to CommonJS in `dist/` | Type errors are caught before deploying. Azure runs the compiled JavaScript; `package.json` `main` points at `dist/functions/*.js`. Source maps make error stack traces show `.ts` line numbers |
| Plain `fetch` for OpenAI moderation, instead of an SDK or axios | `fetch` is built into Node 18+, and the call is simple. Errors are handled explicitly by checking `res.ok` and keeping the HTTP status |
| `openai` npm package for the quality check, using the Azure OpenAI **v1 API** (`OpenAI` client with `baseURL = <host>/openai/v1/`) | Microsoft documents this package for Azure OpenAI in JavaScript; the older `@azure/openai` package is retired. The `AzureOpenAI` class targets the older dated-version API and returns 404 on a `/openai/v1` endpoint. Any endpoint form from the portal works: only the host is used |
| Moderation and AI quality calls run in parallel | The user waits for the slower call, not both added together. Trade-off: the quality call is still paid for when moderation blocks the image |
| Restricted content checked in a **separate** vision call, not added to the quality prompt | One combined prompt caught fewer pixelated photos (40/48 and 38/48 vs 44/48). Two focused calls keep both checks accurate; they run in parallel, so no extra wait. Trade-off: the image is sent twice, so the vision cost roughly doubles |
| Vision timeout 45 s, moderation timeout 30 s | A 14 MB image took 25 s for the quality call and 18 s for the content call (measured locally, mostly upload time). Small images take 2–4 s |
| Original bytes sent to the AI quality model, never resized | Shrinking would hide pixelation and blur, and change the quality being judged |
| Structured output (JSON schema) for the AI verdict | The answer is always machine-readable; a malformed answer fails closed |
| AI quality check runs after the local checks | Free checks remove obviously bad images before any paid call |
| Image sent inline as base64 | Sending a URL instead would mean storing (and exposing) the image before it is checked |
| File type from magic bytes | The client's file name and `Content-Type` can be wrong or faked |
| Fixed 15 MB upload limit (`MAX_UPLOAD_BYTES` in `src/constants.ts`) | Keeps memory use and request time predictable, and stays under OpenAI's 20 MB limit |
| Fail closed on any moderation or AI quality error | An unchecked image must never be stored |
| Separation of concerns: HTTP (`functions/`, `http/`), checks (`pipeline/`, `image/`, `moderation/`, `aiQuality/`), storage (`storage/`), settings (`config.ts`), errors (`errors/`) | Each file has one job. The pipeline knows nothing about HTTP or storage, so it can be reused (e.g. from a queue trigger) and tested on its own. API clients return raw results; decisions live in separate policy/verdict files that are unit-tested without network |
| Fixed values in `src/constants.ts` | Error messages, service names, URLs, error codes and limits are in one place, so wording and values stay consistent. Settings (changeable without a code change) stay in `src/config.ts`; the AI prompt stays in `src/aiQuality/prompt.ts` |
| All settings in `src/config.ts` | One place to see every setting and its default. Empty values use the default; a non-number in a number setting stops the app at startup instead of running with a wrong threshold |
| One global error handler (`withErrorHandling` + `AppError` in `src/errors/`) | Every error has the same JSON shape, a stable `code` and a `requestId`. Other services' error text and internal errors are logged but never returned, so nothing internal leaks |
| Our thresholds **plus** OpenAI's `flagged` verdict | Our settings can only tighten OpenAI's defaults, never loosen them |
| Random UUID blob names | Avoids overwrites, and keeps user-supplied file names out of storage paths |
| Scores saved as blob metadata (`quality`, `moderation`, `moderationrequestid`, `aiquality`) | Audit trail showing why each stored image was allowed. `moderationrequestid` is OpenAI's `x-request-id`, for support cases |
| Moderation model pinned to a dated snapshot (`omni-moderation-2024-09-26`) | `-latest` is upgraded by OpenAI without notice, and our thresholds depend on the scores. Upgrades become a deliberate, tested change |
| Fail closed when `category_applied_input_types` doesn't list `"image"` for every image category | Otherwise an image OpenAI skipped would get all-zero scores and be stored |
| Local quality check runs before both AI calls | Rejects low-quality images faster, and they are never sent to OpenAI or Azure OpenAI |
| Blur measured on a greyscale copy scaled to max 1024 px | Same yardstick for every image size, and fast (tens of milliseconds) |
| `sharp` (libvips) for decoding | Fast, widely used, and handles EXIF rotation. It ships native binaries, so deploy with a **remote build** (see Deploy) |

### Cost option: moderation before the vision model

Today the pipeline favours **speed**:

```
1. sharp local checks
2. OpenAI moderation  ┐ at the same time: the user waits for the slower one
   Azure vision model ┘
```

If the vision model's cost ever needs to come down, the order can be changed to favour **cost**:

```
1. sharp local checks + OpenAI moderation (free)
2. Azure vision model (paid), only for images that passed step 1
```

| | Current (speed first) | Cost option |
|---|---|---|
| Wait for an accepted image | the slower of the two AI calls | moderation **plus** the vision call: about 1.4 s more for a small image, up to about 8 s more near 15 MB |
| Vision call skipped when | the local checks reject the image | the local checks reject the image, **or** moderation blocks it |
| Saving | – | Both vision calls per moderation-blocked image (~$2.4–3.3 per 1,000 skipped). Example: 100,000 uploads a month with 5% blocked saves about $12–17 a month |

**When to switch:** only when the share of moderation-blocked uploads is high, or cost matters more than upload time. For typical traffic, most uploads are accepted, so every user pays the extra wait for a small saving.

**How:** in `screenImage()` (`src/pipeline/screenImage.ts`), await `moderate()` and run `checkSafety()` first, then call `judgeQuality()` only if moderation allowed the image. The fail-closed rules and error codes stay the same. Cancelling the vision call when moderation blocks, without changing the order, does not reliably save money: Azure has usually started processing the image by then.

### Configuration (app settings)

| Setting | Default | Description |
|---|---|---|
| `OPENAI_API_KEY` | (secret) | OpenAI API key |
| `OPENAI_THRESHOLD_SEXUAL` | `0.3` | Block when the `sexual` score ≥ this value |
| `OPENAI_THRESHOLD_VIOLENCE` | `0.4` | Block when the `violence` score ≥ this value |
| `OPENAI_THRESHOLD_VIOLENCE_GRAPHIC` | `0.3` | Block when the `violence/graphic` score ≥ this value |
| `OPENAI_THRESHOLD_SELF_HARM` | `0.3` | Block when any of the three self-harm scores ≥ this value |
| `OPENAI_BLOCK_ON_FLAGGED` | `true` | Also block anything OpenAI itself flags |
| `MIN_IMAGE_WIDTH` | `300` | Reject images narrower than this (pixels) |
| `MIN_IMAGE_HEIGHT` | `300` | Reject images shorter than this (pixels) |
| `MIN_SHARPNESS` | `100` | Reject images with a sharpness score below this. Higher = stricter |
| `QUALITY_AOAI_ENDPOINT` | (required) | Azure OpenAI resource endpoint, e.g. `https://<resource>.openai.azure.com` |
| `QUALITY_AOAI_API_KEY` | (secret) | Key of that Azure OpenAI resource |
| `QUALITY_AOAI_DEPLOYMENT` | `gpt-5.4-mini` | Name of the vision model **deployment** in that resource |
| `BLOCKED_CONTENT` | all | Comma-separated content categories that block an upload: `weapons`, `injuries`, `drugs`, `tobacco`, `alcohol`, `gambling`, `rude_gestures`, `hate_symbols`, `vulgar_text`. `none` turns blocking off. An unknown name stops the app at startup |
| `IMAGES_STORAGE_CONNECTION` | (secret) | Connection string of the storage account that holds images |
| `IMAGES_CONTAINER` | `images` | Container for approved images |

Change a setting in Azure. The app restarts automatically; no redeploy is needed:

```bash
az functionapp config appsettings set -n csafe-poc-func-igc47 -g souvik-rg-96 --settings OPENAI_THRESHOLD_VIOLENCE=0.3
```

### Run locally

Prerequisites: Node.js 20+ (tested on 24), Azure Functions Core Tools v4, Azure CLI (logged in).

```bash
npm install
npm test          # type check, then unit tests: file type, quality checks and blocking policy
npm start         # compiles to dist/, then runs func start: http://localhost:7071/api/upload (no key needed locally)
```

`local.settings.json` must contain the settings above, plus `AzureWebJobsStorage` and `FUNCTIONS_WORKER_RUNTIME=node`. To get the storage connection string:

```bash
az storage account show-connection-string -n csafepocigc47 -g souvik-rg-96 --query connectionString -o tsv
```

After changing code while the host is running, stop it and run `npm start` again (or run `npm run compile`), because the host runs the compiled files in `dist/`.

Other scripts: `npm run compile` (compile only), `npm run typecheck` (check types without compiling).

Add your own OpenAI key as `OPENAI_API_KEY`, and the Azure OpenAI endpoint and key as `QUALITY_AOAI_ENDPOINT` and `QUALITY_AOAI_API_KEY`. **Never commit `local.settings.json`**, and never paste keys into chat or tickets.

### Score images and tune thresholds

```bash
npm run score -- test-images/sharp.jpg path/to/other.jpg
```

Each image goes through the same checks the endpoint uses. Nothing is uploaded or stored. The AI quality line costs one billed Azure OpenAI call per image:

```
blurry.jpg (image/jpeg, 40735 bytes)
  quality: FAIL 800x600 sharpness=7.3 -> Image is too blurry: sharpness 7.3 (minimum 100)
  moderation: ALLOW (768 ms) sexual=0 violence=0 violence/graphic=0 ...
  ai quality: FAIL (... ms, ... tokens) [blurry] ...
```

### Deploy

```bash
npm run deploy
```

This runs the tests, compiles the TypeScript to `dist/`, then runs `func azure functionapp publish csafe-poc-func-igc47 --build remote`. The compiled `dist/` folder is uploaded with the source; Azure runs `dist/functions/*.js`.

**Why the compile script is not called `build`:** during a remote build, Azure runs `npm install` and then `npm run build` if that script exists. Running `tsc` there fails (`sh: 1: tsc: Permission denied`). The code is already compiled locally, so the script is named `compile` and Azure skips that step. Don't rename it back to `build`.

**Always use `--build remote`.** The `sharp` image library includes native binaries. A local build on Windows packages the Windows binaries, which crash on the Linux Function App. A remote build runs `npm install` on Linux in Azure.

Before deploying a change that needs a new setting, add it to the Function App first. Otherwise uploads fail with 502.

### Enable the AI quality check

The code is ready, but needs an Azure OpenAI resource first. In this order:

1. Create an Azure OpenAI resource in `souvik-rg-96`, in a region that offers `gpt-5.4-mini`.
2. Deploy the `gpt-5.4-mini` model in it. Note the deployment name.
3. Add the three `QUALITY_AOAI_*` settings to `local.settings.json`, and test locally with `npm run score -- test-images/*.jpg`.
4. Add the same settings to the Function App:

   ```bash
   az functionapp config appsettings set -n csafe-poc-func-igc47 -g souvik-rg-96 --settings \
     QUALITY_AOAI_ENDPOINT="https://<resource>.openai.azure.com" QUALITY_AOAI_API_KEY="<key>" \
     QUALITY_AOAI_DEPLOYMENT=gpt-5.4-mini
   ```

5. Deploy with `--build remote`.

Without these settings, the new code returns 502 `QUALITY_CHECK_UNAVAILABLE` for every image that passes the local checks.

### How the Azure resources were created

These are kept for reproducibility. The resources already exist, so don't rerun the commands against the same names.

```bash
RG=souvik-rg-96

az storage account create -n csafepocigc47 -g $RG -l centralindia --sku Standard_LRS --kind StorageV2 \
  --min-tls-version TLS1_2 --allow-blob-public-access false

az storage container create -n images --connection-string "<storage connection string>"

az functionapp create -n csafe-poc-func-igc47 -g $RG --storage-account csafepocigc47 \
  --flexconsumption-location centralindia --runtime node --runtime-version 22 --instance-memory 2048

az functionapp config appsettings set -n csafe-poc-func-igc47 -g $RG --settings \
  OPENAI_API_KEY="<key>" \
  OPENAI_THRESHOLD_SEXUAL=0.3 OPENAI_THRESHOLD_VIOLENCE=0.4 OPENAI_THRESHOLD_VIOLENCE_GRAPHIC=0.3 \
  OPENAI_THRESHOLD_SELF_HARM=0.3 OPENAI_BLOCK_ON_FLAGGED=true \
  MIN_IMAGE_WIDTH=300 MIN_IMAGE_HEIGHT=300 MIN_SHARPNESS=100 \
  IMAGES_STORAGE_CONNECTION="<conn>" IMAGES_CONTAINER=images
```

Application Insights was created automatically with the Function App and later deleted for this POC.

### Troubleshooting

| Symptom | Likely cause |
|---|---|
| 401 in Azure | Missing or wrong `x-functions-key` |
| 502 `MODERATION_UNAVAILABLE` | `OPENAI_API_KEY` missing or wrong, OpenAI rate limit hit (free tier: 5,000 a day), an OpenAI outage, or "did not score the image for: …" in the log. Check `func azure functionapp logstream csafe-poc-func-igc47`. Quote the logged `x-request-id` to OpenAI support |
| 502 `QUALITY_CHECK_UNAVAILABLE` | `QUALITY_AOAI_*` settings missing or wrong (wrong deployment name gives 404), Azure OpenAI quota/rate limit (429), timeout, or the model returned an unreadable answer. Check the log stream |
| 422 `QUALITY_TOO_LOW` with `details.reason` for a good image | The AI model judged it wrongly. Check `details.problems` and `details.reason`; adjust `QUALITY_INSTRUCTIONS` in `src/aiQuality/prompt.ts` if it happens often |
| 422 `CONTENT_BLOCKED` with `"detectedBy": "vision-model"` for a harmless image | The content check flagged it. The log line has the text it read (`visible_text`). Adjust `CONTENT_INSTRUCTIONS` in `src/aiQuality/prompt.ts`, or remove that category from `BLOCKED_CONTENT` |
| 415 for a file that looks like a JPEG | The file is really another format (often AVIF or HEIC from browsers and phones). Re-save it as JPEG or PNG |
| 415 for BMP or TIFF | OpenAI doesn't accept these formats. Convert to JPEG or PNG |
| 422 `IMAGE_UNREADABLE` | Corrupt, truncated or animated image. Find the exact cause in the logs by `requestId` |
| 502 `STORAGE_UNAVAILABLE` | `IMAGES_STORAGE_CONNECTION` missing or wrong, or Blob Storage unreachable. Check the log stream |
| 500 `INTERNAL_ERROR` | A bug. Search the log stream for the `requestId` to see the real error |
| 422 `QUALITY_TOO_LOW` for a sharp logo or graphic | Flat images have few edges and score low. Lower `MIN_SHARPNESS` if these must be accepted |
| Function fails to start after deploy, error mentions `sharp` | Deployed with a local build from Windows. Redeploy with `--build remote` |
| Postman shows ⚠ next to the file | The file is outside Postman's working directory. The request still works; the file just isn't shared with teammates |

---

## 6. Path to production

| Area | POC today | Production recommendation |
|---|---|---|
| Moderation | OpenAI free endpoint, pinned snapshot | Compliance sign-off; paid usage tier sized to volume; add a fallback service for outages |
| Child safety | Not covered for images | OpenAI CSAM classifier and/or hash matching, user reporting, human review, reporting process |
| User identity | Function key only | User authentication; send a hashed safety identifier to OpenAI |
| Secrets | Keys in Function App settings | **Key Vault** references; managed identity for Azure Storage and Azure OpenAI (keyless, via `@azure/identity`) |
| API auth | Function key | Entra ID / API Management in front of the function; per-user identity for abuse tracking |
| Resilience | Single attempt; fails closed | Retry with backoff on 429/5xx; fallback service |
| Coverage gaps | Restricted content checked by the vision model; tested on synthetic images and 12 real photos | Benchmark the content check on a labelled set of real photos per category |
| Blocked content | Discarded | Per PO decision: discard, or a quarantine container with restricted access and a retention policy |
| Accuracy | Tested on a handful of images | Benchmark moderation and the blur threshold on a curated test set of real uploads; re-run before moving to a new model snapshot |
| Observability | Live log stream only | Application Insights with a dashboard: uploads, block rate per category, latency, error rate, plus alerts |
| Networking | Public endpoints | Private endpoint / VNet integration for Azure Storage |
| Delivery | Manual `func publish` | CI/CD pipeline (GitHub Actions / Azure DevOps) plus infrastructure as code (Bicep/Terraform) |

---

## 7. References

- [OpenAI Moderation guide](https://developers.openai.com/api/docs/guides/moderation)
- [OpenAI Moderations API reference](https://developers.openai.com/api/reference/resources/moderations/methods/create)
- [OpenAI omni-moderation model page](https://developers.openai.com/api/docs/models/omni-moderation-latest)
- [OpenAI CSAM Image Classifier](https://developers.openai.com/api/docs/guides/csam-classifier) and [CSAM guidance](https://developers.openai.com/api/docs/guides/csam-guidance)
- [OpenAI data controls (retention, training, residency)](https://developers.openai.com/api/docs/guides/your-data)
- [Azure OpenAI: use vision-enabled chat models (JavaScript)](https://learn.microsoft.com/azure/foundry/openai/how-to/gpt-with-vision?pivots=programming-language-javascript)
- [openai npm package](https://www.npmjs.com/package/openai)
- [sharp image library](https://sharp.pixelplumbing.com/)
- [Azure Functions Node.js v4 developer guide](https://learn.microsoft.com/azure/azure-functions/functions-reference-node)
- [Azure Functions Flex Consumption plan](https://learn.microsoft.com/azure/azure-functions/flex-consumption-plan)
- [Azure Blob Storage JavaScript client](https://learn.microsoft.com/javascript/api/overview/azure/storage-blob-readme)
