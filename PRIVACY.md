# Privacy

Annotate collects nothing. It has no account, no analytics and no advertising, and its makers receive no data from it.

- **Your files** stay in the folder you open. The app can only read folders that you choose.
- **Annotations, labels and checks** are written into that folder. A list of your tasks is kept on this Mac so that large jobs open quickly. It can be built again at any time.
- **The model** runs on this Mac. What it reads and what it writes are not sent anywhere.
- **Keys and tokens** that you enter are kept in your Keychain and are used only for the storage they belong to.

The app uses the network only for these things, and only when you set them up:

- **Your storage**, such as S3 or Git LFS, when you connect one. Files are then copied between it and your folder.
- **Your phone**, when you turn on "Let my phone open the jobs". Your phone then reaches this Mac over your own network. Anyone with the private link can read and annotate the jobs.
- **YouTube**, when a job shows a part of a YouTube video. The video comes from YouTube, and YouTube's own privacy policy applies to it.

To remove everything, delete the app and your folder. The list of tasks is in `~/Library/Containers/com.victorqueiroz.annotate`.

Last changed on 24 December 2026.
