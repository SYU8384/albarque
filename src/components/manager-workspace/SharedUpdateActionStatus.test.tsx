import {expect,it} from "vitest";
import {render,screen} from "@testing-library/react";
import {NextIntlClientProvider} from "next-intl";
import {SharedUpdateActionStatus} from "./SharedUpdateActionStatus";
it.each([["en","Added to calendar"],["ja","カレンダーに追加済み"],["zh-CN","已添加到日历"]])("shows a quiet outcome in %s without a second action request",(locale,label)=>{
 render(<NextIntlClientProvider locale={locale} messages={{}}><SharedUpdateActionStatus actions={[{id:"a",proposalId:"p",kind:"calendar",title:"Club",sourceIds:["email"],state:"saved"}]}/></NextIntlClientProvider>);
 expect(screen.getByText(label)).toBeInTheDocument();expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
