# Story & Credits — Revelune

> The story and special thanks are also kept at the bottom of [README.md](README.md).
> This file exists so the main page's first screen can stay technical and English-first.

## 開發緣起與故事

Revelune 是一個由 14 歲開發者在短短 4 個月內從零打造完成的開源專案。

回顧這段旅程，一切始於 2025 年中。當時我剛接觸 Roblox 腳本，還只是一個連 Lua 語法都不懂的新手。從最初嘗試把「體型放大」與「飛行」功能拼裝改編，到花了一週啃完基礎教學、把數值一點點推向極限；後來又跨足 Python 與網頁 JavaScript 開發，並整合出了三合一載入器「美團腳本」（這也是專案環境路徑 MeituanHappyDog 的由來）。

在見證了腳本圈從開源共好走向封閉加密、大家只能依賴黑箱機器人解碼的現況後，我決定不再只當工具的使用者，而是親手打造一套透明、不改動原檔、人人都能一鍵上手的本地反混淆整合工具。在消化完核心逆向架構後，面對龐大的多引擎串接、嚴苛的位元組防呆與數十套回歸測試工程，我引入了 AI 協作與每日自動化工作流（歷經超過 700 輪自動迭代與驗證），在 4 個月內將 Revelune 一步步打磨成現在這個發布級的樣貌。

## Story Behind Revelune (English)

Revelune was built from scratch in just 4 months by a 14-year-old developer.

My journey started in mid-2025 as a complete beginner who didn't even know basic Lua syntax. From piecing together simple Roblox scripts and pushing game mechanics to their limits, to picking up Python and web JavaScript—which eventually led to creating my all-in-one loader, Meituan Script (the origin behind the MeituanHappyDog environment path in this repo).

After watching the scripting community shift from open-source sharing toward heavy commercial obfuscation and closed black-box bots, I decided to build a transparent, non-destructive, one-click local deobfuscator that anyone could run safely on their own machine. Combining reverse-engineering fundamentals with an AI-assisted daily automation workflow (spanning over 700 automated build and verification rounds), Revelune evolved into the full-featured suite you see today.

## 特別致謝（Special Thanks）

- **ccjvwsod**：感謝在 Discord 上無私開源反虛擬化核心原始碼（Thanks source to ccjvwsod on Discord），成為本專案底層引擎最重要的基石；本版本在此基礎上以 Node.js 重新建構外層驅動，實現了多實例並發與多工具自動級聯。
- **育成**：感謝一路上的技術啟發、核心資源提供與無私分享，沒有當初的推一把就沒有後來的美團腳本與 Revelune。
- **作者／維護者**：ezez.ez（Discord：`ezez.ez`）。本專案採 AGPL-3.0-only；
  重散布、改作或透過網路提供本專案時，請保留作者標示與授權原文（見 `LICENSE` 與 `NOTICE`）。
- **協助者**：caomod2077（舊授權檔保留了這個名字，經確認為協助者，不是作者）。

## Credits

Thanks source to **ccjvwsod** on Discord
This version was rebuilt by me using Node so that multiple Deobf instances can run simultaneously
