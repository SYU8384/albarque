import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { MailNavigation } from "./mail-navigation";
it("separates Needs action, For review, Updates without moving messages",()=>{
 const onView=vi.fn(),onSection=vi.fn();
 render(<NextIntlClientProvider locale="en" messages={{}}><MailNavigation view="inbox" workflows={["suggestions","important"]} counts={{suggestions:2,important:1,waiting:1,fyi:40,done:1,spam:0,trash:0}} onView={onView} onSection={onSection}/></NextIntlClientProvider>);
 expect(screen.getByRole("button",{name:/Needs action/})).toHaveTextContent("2");
 expect(screen.getByRole("button",{name:/For review/})).toHaveTextContent("1");
 fireEvent.click(screen.getByRole("button",{name:/For review/}));expect(onSection).toHaveBeenLastCalledWith(["important"]);
 fireEvent.click(screen.getByRole("button",{name:/Updates/}));expect(onSection).toHaveBeenLastCalledWith(["fyi"]);
 expect(screen.queryByRole("button",{name:"Following"})).not.toBeInTheDocument(); expect(screen.queryByRole("button",{name:/Waiting/})).not.toBeInTheDocument(); expect(screen.getByRole("button",{name:/Updates/})).toHaveTextContent("41"); fireEvent.click(screen.getByRole("button",{name:"All mail"}));expect(onView).toHaveBeenLastCalledWith("all");
});
