# Onebox regression: simplecast.com

We’ve noticed that the oneboxing for simplecast.com has recently broken.

Here’s an example of how it used to appear:

Now, however the Oneboxing a simplecast link does nothing (raw link is displayed).

PM me and I can give an example link to use for debugging.

---

## Comments

> **Falco** · 2021-04-23
>
> Testing
>
> `https://player.simplecast.com/0d75cbd8-adc8-4c7d-9f91-4ace448ff66f`
>
> player.simplecast.com
>
> ### Simplecast -- Let your voice be heard
>
> `https://aboutpodcasting.simplecast.com/episodes/podcaststructure`
>
> `<iframe height="200px" width="100%" frameborder="no" scrolling="no" seamless src="https://player.simplecast.com/0d75cbd8-adc8-4c7d-9f91-4ace448ff66f?dark=true&hide_share=true"></iframe>`
>
> ---
>
> Looks like using the SimpleCast embed code directly is working (as long as the iframe is allowed in the site setting). Where you using a different method @Grayden_Shand ?

> **Grayden_Shand** · 2021-04-23
>
> Falco:
>
> > Looks like using the SimpleCast embed code directly is working (as long as the iframe is allowed in the site setting). Where you using a different method @Grayden_Shand ?
>
> Thanks Rafael, good to know that the direct embeds work.
>
> We’ve always used the second link structure:
>
> To show that it used to work, here’s a a post on one of our private sites which uses that link structure and still has the embed: https://pod8.akimbo.com/t/about-the-2-the-magical-power-of-starting-small/17
>
> If you look at the raw markdown for that post, you’ll see the embed uses the link structure I referenced. I’m guessing that if I edited the post now, the embed would disappear.
