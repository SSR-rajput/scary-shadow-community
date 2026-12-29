# Scary Shadow Community 👻 — Render par free hosting

Ye tumhari community chat website ka poora code hai. Fans bas **naam daalkar join**
karenge (password nahi), 3 rooms me chat karenge — **Aam Baat, Horror Kahaniyan,
Video Par Baat** — online members dikhenge, messages par 👻😱❤️🔥 reactions
lagenge, aur tumhe **Creator badge** milega jisse tum kisi ka bhi galat message
delete kar sakte ho.

**🎙️ Voice Call bhi hai:** har room me **"Voice Call Join Karo"** button dabakar
mic Allow karo, phir us room ke log awaaz se baat kar sakte hain (ek room me
max 8 log). Bolne wale ke naam par hari ring chamkegi, mute/unmute aur call
chhodna bhi hai, aur Creator kisi ko bhi voice call se hata sakta hai. Chat
call ke dauraan bhi chalti rahegi. Awaaz seedha ek phone se doosre phone tak
jati hai (WebRTC) — server par kuch record nahi hota.

**Dobara join:** page band karke wapas aao, network kate, ya website restart ho
jaye — naam pehle se bhara milega, bas **Join** dabao. Voice call disconnect ho
to page khud dobara join karne ki koshish karta hai, warna **"Dobara Join
Karo"** button milta hai. Upar **"↩ Dobara Join / Naam badlo"** se kabhi bhi
naam wale page par wapas ja sakte ho. Creator kisi ko voice se hataye to wo
banda baad me dobara join kar sakta hai (hamesha ke liye ban nahi hota).

> **Ek seema samajh lo:** kuch networks (khaas taur par kuch office/college Wi-Fi
> ya sakht mobile networks) par bina TURN server ke call connect nahi bhi ho
> sakti — banda call me dikhega par awaaz nahi aayegi. Ghar ke Wi-Fi aur aam
> mobile data par aam taur par chal jati hai. Aage zaroorat padi to free TURN
> service jodkar ye bhi theek ho jayega.

## Creator kaise banein (important)

1. Join screen par naam me **Shashank** likho.
2. Neeche "Main Creator hoon" par tap karke **Creator code** daalo.
3. Creator code Render par set hota hai (neeche step 6 dekho). Code kisi ko mat batao.
   Local test ke liye default code `scary123` hai — Render par apna code rakho.

## Render par deploy — step by step

1. **Account banao:** render.com par jao, "Get Started" dabao, GitHub ya email se
   free account banao.
2. **Code GitHub par daalo:** github.com par ek naya repository banao
   (jaise `scary-shadow-community`), aur is folder ki saari files usme upload karo
   (Add file → Upload files). `data.json` upload mat karo agar ban gayi ho.
3. Render dashboard me **New +** → **Web Service** dabao.
4. Apna GitHub account connect karke `scary-shadow-community` repository chuno.
   (Ya "Public Git repository" me repo ka link daal do.)
5. Settings aise rakho:
   - Name: `scary-shadow-community`
   - Runtime: Node
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Instance Type: **Free**
6. **Environment Variables** me ye add karo:
   - `CREATOR_CODE` = apna secret code (jaise koi mushkil shabd + number).
     Yahi code join karte time Creator banne ke liye lagega.
7. **Create Web Service** dabao. 2–5 minute me website live ho jayegi.
8. Tumhara link kuch aisa milega:
   **https://scary-shadow-community.onrender.com**
   Yahi link fans ko bhejo — YouTube description, Instagram bio, story me lagao.

> Shortcut: repo me `render.yaml` file pehle se hai. Render me **New + → Blueprint**
> chuno aur repo select karo, to saari settings apne aap bhar jayengi. Bas
> `CREATOR_CODE` ki value wahan set kar dena.

## Features

- Naam se join, 3 rooms, chat + reactions, Creator delete
- 🎙️ Voice calling har room me (max 8 log), Creator kisi ko hata sakta hai
- ▶️ **YouTube — Sab Saath Suno:** har room me gaane ka naam search karo ya
  YouTube link (watch / Shorts / Live / music) chipkao. Jo chalega wo poora
  room ek saath, ek hi jagah se sunega; der se aane wala bhi wahi se judega.
  Koi bhi queue me gaana laga sakta hai; chalane wala ya Creator
  pause/seek/skip/band kar sakta hai; Creator queue saaf kar sakta hai.
  Awaaz (volume) har bande ki apni hai. Kuch videos par malik ne embed band
  rakha hota hai — wo yahan nahi chalenge, doosra video try karo.

## Dhyaan dene wali baatein

- **Free tier slow start:** Render free par website 15 minute khaali rahe to so
  jati hai. Pehla visitor aane par khulne me 30–60 second lag sakte hain, phir
  normal chalegi.
- **Data reset:** Messages/members `data.json` file me save hote hain. Render free
  par file system temporary hai — redeploy ya restart par purane messages saaf ho
  sakte hain. Shuruaat ke liye theek hai; community badi ho jaye to free database
  (jaise Neon/Supabase) jodna padega.
- Creator code bhool jao to Render dashboard → Environment me jaakar badal sakte ho.
- Koi bhi naam daalkar join kar sakta hai, isliye galat message dikhe to Creator
  bankar delete kar do.

## Local computer par test

```
npm start
```
Phir browser me http://localhost:3000 kholo. Creator code (local): `scary123`
