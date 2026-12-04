# Activity photo slider

Send a photo and caption, and it shows up on your slider about a minute later, already resized, rotated the right way and labelled with the date and event name.

**Live page:** https://nabildewan.github.io/activity-slider/activities/
**Add a photo:** https://github.com/nabilDewan/activity-slider/issues/new?template=add-activity-photo.yml

---

## One-time setup (2 minutes)

1. **Turn on GitHub Pages:** go to **Settings → Pages**. Under **Source**, choose **Deploy from a branch**, then select **main** and **/ (root)**, and click **Save**. The site goes live about a minute later.

2. **Check Actions can write to the repo:** go to **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions**, then click **Save**. If it's already set, you don't need to change anything.

3. **Rename your existing photos (optional):** I had to guess the names of your 4 old photos ("Industry visit", "Award ceremony", "Hands-on workshop"). Their dates are the days they were first uploaded to your site. To fix these, open `activities/gallery.json` on GitHub, click the ✏️ pencil, edit `event`, `date` and `caption`, and commit.

## Adding a photo (every time)

1. Open the **Add a photo** link above. Bookmark it, or add it to your phone's home screen.
2. Fill in:
   - **Event name** (required)
   - **Date** (optional). If you leave it empty, the date the photo was taken is used, or today's date if the photo doesn't have one.
   - **Caption** (optional)
   - **Photo**: drag it in, paste it, or tap to attach. You can attach several, and each one becomes its own slide.
3. Click **Create**.

A bot then does the rest:
- turns the photo the right way up and removes location and other camera data
- makes a 1920 px version for desktop and a 960 px version for phones and Notion, both in WebP (typically 50–150 KB instead of several MB)
- adds the photo to the slider with the date and event name, newest first
- comments "✅ Added" on the issue and closes it

If something's wrong (no photo, unreadable date), the bot comments with the reason and leaves the issue open. Edit the issue, then close and reopen it to try again.

**To change a slide:** edit the issue, then close and reopen it. The slide is rebuilt with the new details.
**To remove a slide:** comment `/remove` on its issue.

Only you (and collaborators you've added) can trigger the bot. Issues opened by anyone else are ignored.

## Embedding in Notion

In Notion, type `/embed`, paste
`https://nabildewan.github.io/activity-slider/activities/`
then drag the embed's corners to size it (16:9 works well).

`https://nabildewan.github.io/activity-slider/` also works; it forwards to the slider.

## How the slider behaves

- The whole photo is always shown, never cropped. A blurred copy of the photo fills the space around it, so portrait and landscape photos both look good.
- **Timing:** each slide stays up long enough to read it, about 4 seconds plus reading time for the caption, between 5 and 14 seconds.
- **Controls:** arrows, tap the progress bars at the top to jump, swipe on phones, keyboard ← →, and a pause/play button.
- It pauses while your mouse is over it, when the Notion page is scrolled away from it, and when the browser tab is hidden.
- Only the current, next and previous photos load, and phones download the smaller version.

### Options (add to the URL)

| Option | Example | Effect |
|---|---|---|
| `interval` | `?interval=8` | fixed 8 seconds per slide |
| `limit` | `?limit=10` | only the 10 newest photos |
| `fit` | `?fit=cover` | fill the frame edge to edge (crops) |
| `autoplay` | `?autoplay=0` | start paused |
| `order` | `?order=oldest` | oldest first |

You can combine them, e.g. `.../activities/?limit=12&interval=7`.

## Notes

- Use JPG, PNG or WebP. iPhones normally convert HEIC to JPG when you upload through the browser.
- If a photo doesn't appear after 2–3 minutes, open the repo's **Actions** tab and look at the latest "Activity gallery" run.
