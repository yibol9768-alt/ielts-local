// 测试和端到端打分共用的样例：一整套 10 题（Part 1 ×4、Part 2 ×1 + 追问、Part 3 ×4），ChatGPT 网页 / App「You said / ChatGPT said」复制格式。
// 开头是用户贴进去的练习资料，中间夹着 ChatGPT 的简短点评，最后是 ChatGPT 的反馈和它自己给的分（不应参与 AI 打分）。
export const SAMPLE_10 = `You said:
# IELTS Speaking — Full test
Act as an IELTS speaking examiner. Ask one question at a time.

## Questions
### Part 1 — Hometown
1. Where is your hometown?
2. What do you like most about it?
### Part 1 — Reading
3. Do you like reading books?
4. What kind of books did you read as a child?
### Part 2 — Cue card
5. **Describe a time when you helped someone.**

You should say:
- who you helped
- how you helped them
and explain how you felt about it.

6. Rounding-off question (ask right after my 2-minute talk): Do you often help other people?
### Part 3 — Discussion
7. Why do some people not like to help others?
8. Should children be taught to help others at school?
9. Do you think people help each other less than in the past?
10. How can governments encourage people to volunteer?

## Feedback (right after question 10, or when I say "That's the end of the test. Please give me feedback.")
5. Only if you gave band scores: end the feedback with ONE final line in exactly this format:
\`SCORES: FC <band> | LR <band> | GRA <band> | P <band> | Overall <band>\`

ChatGPT said:
Great, let's begin. Good afternoon. My name is Alex and I'll be your examiner today. Let's talk about your hometown. Where is your hometown?

You said:
My hometown is Yangzhou, it's a small city in Jiangsu province, near the Yangtze river. It is famous for it's gardens and the food, like the fried rice. I live there for eighteen years before I go to university in Nanjing.

ChatGPT said:
Thank you. What do you like most about it?

You said:
Um, I think the most thing I like is the slow lifestyle. People there are not so in a hurry like in big cities, and in the evening you can walk along the canal and, you know, enjoy the breeze. Also the food is very cheap and delicious.

ChatGPT said:
Let's move on to reading. Do you like reading books?

You said:
Yes, I like it very much. Especially in the weekend I will read some novels or some books about history. Reading make me relax and I can learn a lot of knowledge from it.

ChatGPT said:
Nice. What kind of books did you read as a child?

You said:
When I was a child I mostly read comic books and some fairy tales, like the Grimm's stories. My mother bought a lot of picture books for me and every night she read one story before I sleep.

ChatGPT said:
Now I'm going to give you a topic and I'd like you to talk about it for one to two minutes.
Describe a time when you helped someone.
You should say: who you helped, how you helped them, and explain how you felt about it.
You have one minute to prepare. Please start when you're ready.

You said:
OK, I want to talk about a time when I helped my neighbour, an old lady who lives alone on the same floor as me. It was last winter, and one day I saw her carrying a big bag of rice up the stairs, because our building doesn't have elevator. She was walking very slowly and breathing heavily, so I went to her and asked if she need help. I carried the rice to her home and after that I also helped her to buy groceries every weekend for about two months, because her son was working in another city. At first she was a bit shy to ask me but later we became quite close, she even taught me how to make dumplings. I felt really happy about it, because it's a small thing for me but it made a big difference for her. And it also made me realise that in modern cities, neighbours don't really talk to each other, which is a pity.

ChatGPT said:
Thank you. Do you often help other people?

You said:
Yes, I think so. If my friends or classmates have some problems, for example with homework, I will try my best to help them.

ChatGPT said:
Let's talk about helping others in general. Why do some people not like to help others?

You said:
I think there are several reasons. First, people are very busy nowadays, they don't have time. Second, some people are afraid of being cheated, because in China there are some news that old people fall down and when someone help them they blame the helper. So people become more careful and they don't want to get into trouble.

ChatGPT said:
(Quick note: good use of a real example there.) Should children be taught to help others at school?

You said:
Definitely yes. School is not only a place to learn knowledge but also a place to learn how to be a good person. If teachers organise some activities, like visiting the nursing home, children can understand the feeling of helping others, and this habit will benefit them for whole life.

ChatGPT said:
Do you think people help each other less than in the past?

You said:
Maybe in some ways yes. In the past, people lived in the same village for many generations so they knew each other very well and they helped each other naturally. But now we have more ways to help, like online donation or volunteer platforms, so I would say the way of helping has changed rather than decreased.

ChatGPT said:
How can governments encourage people to volunteer?

You said:
I think government can give some rewards, for example volunteer hours can be counted for university application or job promotion. And they can also make more publicity on TV and social media to show the stories of volunteers, so more people will be inspired.

You said:
That's the end of the test. Please give me feedback.

ChatGPT said:
Here is your feedback.
Fluency & Coherence: Band 6.5 — you spoke at length with clear organisation.
Lexical Resource: Band 6.0 — some good collocations, but repetition of "some".
Grammatical Range & Accuracy: Band 5.5 — frequent tense errors ("I live there for eighteen years").
Pronunciation: Band 6.5 — generally clear.
Three strengths ... Three improvements ...
SCORES: FC 6.5 | LR 6.0 | GRA 5.5 | P 6.5 | Overall 6.0
`;
