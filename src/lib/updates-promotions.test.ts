import {expect,it} from "vitest";
import {isUpdatesPromotion} from "./updates-promotions";
import {proactiveExclusion,parseProactiveAssessment} from "./proactive-email-policy";
import {numberUpdateSources,parseUpdateFinding} from "./updates-policy";
it.each([
 ["007 First Light and 6 other items from your Steam wishlist are now on sale!","40% off"],
 ["Last day: save 20%","Use your coupon before midnight."],
 ["【本日まで】２０％ＯＦＦ！","今すぐ予約して割引を獲得。"],
 ["限时优惠8折","立即抢购，点击退订。"],
])("excludes offers regardless of wishlist relevance: %s",(title,body)=>{
 expect(isUpdatesPromotion(title,body)).toBe(true);
 expect(proactiveExclusion({id:"m",sender:"store",subject:title,text_body:body,received_at:"2026-11-03"})).toBe("promotion");
});
it.each([
 ["Your appointment is confirmed","November 17, 15:00. Next time save 20% off."],
 ["Your receipt","Payment received for order #A123. Save 20% next time."],
 ["Flight cancelled","Your flight has been cancelled. Discount offers below."],
 ["ご予約内容の確認","予約番号 A123。診療日時は11月17日15時です。次回20%OFF。"],
 ["Payment failed","Please update the payment method for your booking. Coupon offers below."],
])("retains transactional facts with incidental marketing: %s",(title,body)=>expect(isUpdatesPromotion(title,body)).toBe(false));
it("enforces marketing exclusion after inference in both assessment paths",()=>{
 const mail={id:"m",sender:"Steam",subject:"Wishlist games are on sale",text_body:"Wishlist discount: save 75% today.",received_at:"2026-11-03"};
 const finding={decision:"surface",reason:"Relevant wishlist"};
 expect(parseProactiveAssessment(JSON.stringify(finding),[mail])).toMatchObject({decision:"skip",reason:"promotion"});
 expect(parseUpdateFinding(JSON.stringify(finding),numberUpdateSources([{type:"email",id:"m",version:"v",title:mail.subject,body:mail.text_body,links:[]}]))).toMatchObject({decision:"skip",reason:"promotion"});
});

it.each([
 ["Student discount certificate issuance paused", "The university will not issue certificates November 16–22."],
 ["Research request", "Please check the discount variable in Table 2."],
])("does not confuse mentioning a discount with selling something: %s",(title,body)=>expect(isUpdatesPromotion(title,body)).toBe(false));
it.each([
 ["Save 20% on your appointment", "Book now to claim your discount."],
 ["Coupon for your order", "Use code SALE20."],
 ["予約確定で20%OFF！", "今すぐ予約して割引を獲得。"],
])("does not mistake marketing booking language for an actual transaction: %s",(title,body)=>expect(isUpdatesPromotion(title,body)).toBe(true));

it.each([
 "rawfishwormさん、zzzzqqmからの未読メッセージ１件があります",
 "You have one unread message from Wen",
])("skips routine Instagram reminders in both assessment paths: %s", subject => {
 const mail = {id:"m",sender:"Instagram <notification@mail.instagram.com>",subject,text_body:"Open Instagram to view your messages.",received_at:"2026-11-05"};
 const reply = JSON.stringify({decision:"surface",reason:"Unread DM"});
 const sources = numberUpdateSources([{type:"email",id:mail.id,version:"v",title:subject,body:mail.text_body,sender:mail.sender,links:[]}]);
 const skip = {decision:"skip",reason:"routine_message_reminder"};
 expect(proactiveExclusion(mail)).toBe(skip.reason);
 expect(parseProactiveAssessment(reply,[mail])).toEqual(skip);
 expect(parseUpdateFinding(reply,sources)).toEqual(skip);
 expect(proactiveExclusion({...mail,sender:"person@example.org"})).toBeUndefined();
 expect(proactiveExclusion({...mail,subject:"Suspicious login to Instagram"})).toBeUndefined();
});
