// The seven buyer-question pages: one list, read by the pages, their FAQ structured data, llms.txt/llms-full,
// the /mcp server and the WebMCP tools, so a page and an AI agent can never give different words.
// Source: the owner-approved package "buyer-questions-2026-11-29/PAGES.md" (owner marked every answer, 2026-11-29).
// Every sentence is his, or owner-ruled wording. Never correct, join, trim or add to a sentence here;
// buyer-questions.test.mjs fails if any page differs from this file.
// A block is { type: 'p', text } or { type: 'table', rows: [[cell, cell], ...] }. A page's closing line has no heading.

export const buyerQuestionPages = [
  {
    "path": "/buying-an-industrial-centrifuge/",
    "title": "Buying an Industrial Centrifuge: Price, What Comes With It, New or Reconditioned, Warranty",
    "sections": [
      {
        "heading": "How much does an industrial centrifuge cost?",
        "blocks": [
          {
            "type": "p",
            "text": "Disc stack centrifuges are typically supplied as complete plug-and-play modules. A complete self-cleaning module starts in the low $40Ks, EXW Warren MI. Decanters are often supplied as a standalone reconditioned decanter with a loose control panel. That starts in the mid to upper $40Ks, EXW Warren MI. A complete decanter skid module is much more expensive."
          }
        ]
      },
      {
        "heading": "How much cheaper is a reconditioned industrial centrifuge than a new one?",
        "blocks": [
          {
            "type": "p",
            "text": "A base re-manufactured disc centrifuge costs 40% to 60% of new machines of similar capacity."
          },
          {
            "type": "p",
            "text": "However, with additional options, a factory-new centrifuge’s cost rises faster than a similarly equipped re-manufactured centrifuge with new optional accessories."
          }
        ]
      },
      {
        "heading": "Should I buy a new, a reconditioned or a used industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "New centrifuges from the manufacturer are the first choice for most but are often not cost-feasible. The next option is a re-manufactured centrifuge from the OEM or a reputed centrifuge company. And finally, used ‘As-Is’ centrifuges are also an option but not recommended for safety reasons."
          }
        ]
      },
      {
        "heading": "What comes with an industrial centrifuge when I buy it? Are the pump, heater and control panel included?",
        "blocks": [
          {
            "type": "p",
            "text": "A local control panel (LCP) is part of the base centrifuge skid supplied by Dolphin Centrifuge."
          },
          {
            "type": "p",
            "text": "Accessories such as feed pumps, electric pre-heaters, pre and post-filters, sludge handling systems, etc., can add significant costs to the centrifuge system."
          }
        ]
      },
      {
        "heading": "What warranty comes with a reconditioned industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "Yes, all our reconditioned centrifuges come with a 6-month mechanical warranty with a written warranty statement provided with the formal proposal."
          },
          {
            "type": "p",
            "text": "A 12-month mechanical warranty is available as an optional add-on."
          }
        ]
      },
      {
        "heading": "Is a reconditioned industrial centrifuge as good as a new one?",
        "blocks": [
          {
            "type": "p",
            "text": "The efficiency of a disc stack centrifuge is a factor in bowl speed. Therefore, as long as the centrifuge is operating at the design speed, the separation efficiency of the centrifuge is maintained. An adequately remanufactured disc stack centrifuge has the same separation efficiency as a new centrifuge."
          }
        ]
      },
      {
        "heading": "What should I ask a seller before I buy a used industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "Ideally, the seller should have the centrifuge on offer physically inspected and available for the prospective buyer's inspection before purchase. What kind of warranty do you offer? Can we see your warranty statement?"
          }
        ]
      },
      {
        "heading": "What was done to a reconditioned industrial centrifuge before it was sold?",
        "blocks": [
          {
            "type": "p",
            "text": "Our remanufacturing process starts with the base from sandblasting, double-coating, replacing all consumable parts and bearings regardless of their condition, stand-alone centrifuge testing, and complete system testing. A used centrifuge is remanufactured from scratch following the OEM rebuild process."
          }
        ]
      },
      {
        "heading": "How do I pay for an industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "Typically, most centrifuges that are built to order have a deposit, followed by a balance payment due before the tested equipment is picked up by the customer."
          }
        ]
      }
    ]
  },
  {
    "path": "/industrial-centrifuge-delivery-testing-and-support/",
    "title": "Industrial Centrifuge Delivery, Testing and Support",
    "sections": [
      {
        "heading": "How long does it take to get a reconditioned industrial centrifuge after I order it?",
        "blocks": [
          {
            "type": "p",
            "text": "A bare reconditioned centrifuge of the very small sizes, such as the MAB 103 or MAB 104, takes 4 to 8 weeks. A module involves fabrication, painting, controls and pumps, so a module takes 8 weeks and over. A self-cleaning module such as the DMPX-014 takes 12 to 20 weeks."
          }
        ]
      },
      {
        "heading": "Can I send a sample of my oil to be tested in an industrial centrifuge before I buy one?",
        "blocks": [
          {
            "type": "p",
            "text": "We process customer samples through our Alfa Laval Lab Scale Disc Centrifuge (manual clean type) to determine the applicability of centrifugation as a possible separation method."
          },
          {
            "type": "p",
            "text": "The customer benefits by being able to evaluate centrifuge performance on their product."
          },
          {
            "type": "p",
            "text": "A testing charge depends on the type and volume of fluid to be tested."
          }
        ]
      },
      {
        "heading": "Has anyone used an industrial centrifuge for my kind of job? Can the seller give me references?",
        "blocks": [
          {
            "type": "p",
            "text": "Yes, we can provide you references of customers who have been with Dolphin Centrifuge for years."
          },
          {
            "type": "p",
            "text": "We invite all potential customers to visit us at our facility to get a feel for our work and our capabilities."
          }
        ]
      },
      {
        "heading": "Who can service or repair my industrial centrifuge, and who helps me after I buy it?",
        "blocks": [
          {
            "type": "p",
            "text": "Dolphin Centrifuge has the expertise and knowledge to service and repair Alfa Laval disc centrifuges."
          },
          {
            "type": "p",
            "text": "A 6-month mechanical warranty, per the Guarantee of Warranty attached to the proposal, plus ongoing technical support for the original purchaser for the life of the machine."
          },
          {
            "type": "p",
            "text": "Dolphin Centrifuge also provides on-site centrifuge service options as part of a PM schedule or on an as-needed basis."
          }
        ]
      },
      {
        "heading": "Who arranges shipping for an industrial centrifuge, and who pays for it?",
        "blocks": [
          {
            "type": "p",
            "text": "EXW Dolphin manufacturing facility, Warren, Michigan. Freight and taxes are excluded. Buyer will pay all freight costs."
          }
        ]
      },
      {
        "heading": "Can I rent an industrial centrifuge to try it before I buy?",
        "blocks": [
          {
            "type": "p",
            "text": "We have a couple of rental centrifuges, but they are very specific, for very common applications like crude oil or tank bottoms. Typically, we don't have rental centrifuges, because for most applications we have to custom build the centrifuge, and it is not financially viable to build them for short rental periods. So most of the centrifuges we have are for purchase only."
          }
        ]
      }
    ]
  },
  {
    "path": "/industrial-centrifuge-life-and-maintenance/",
    "title": "How Long an Industrial Centrifuge Lasts and What Maintenance It Needs",
    "sections": [
      {
        "heading": "How long does an industrial centrifuge last?",
        "blocks": [
          {
            "type": "p",
            "text": "Alfa Laval disc stack centrifuges are the industry standard for centrifuge durability and longevity. It is not uncommon to see Alfa Laval centrifuges operating 50 years after manufacture."
          }
        ]
      },
      {
        "heading": "Which parts of an industrial centrifuge wear out first?",
        "blocks": [
          {
            "type": "p",
            "text": "Certain areas in a disc stack centrifuge bowl are prone to wear in abrasive material applications. The sludge ejection ports are the areas that experience maximum wear in such applications."
          },
          {
            "type": "p",
            "text": "The discs in a disc stack centrifuge do not wear out under normal operating conditions."
          }
        ]
      },
      {
        "heading": "Can an industrial centrifuge run all day, every day?",
        "blocks": [
          {
            "type": "p",
            "text": "Yes. Self-cleaning centrifuges can work all day, every day, for several days at a time. Manual clean centrifuges need to be stopped to clean the bowl."
          }
        ]
      },
      {
        "heading": "Is an industrial centrifuge hard to maintain? Can my own mechanic do it?",
        "blocks": [
          {
            "type": "p",
            "text": "Disc stack centrifuges are simple to maintain due to their robust but straightforward mechanical design. As with all machinery, an adequately trained technician can service and maintain the centrifuge."
          },
          {
            "type": "p",
            "text": "Initial operator training and service guidance from an established manufacturer or specialized centrifuge company will ensure the ability of the end-user to service and maintain the centrifuge."
          }
        ]
      },
      {
        "heading": "How often does an industrial centrifuge need to be serviced?",
        "blocks": [
          {
            "type": "p",
            "text": "Depending on the manufacturer's recommendation, a disc stack centrifuge user should change the lubricating oil every 2,000 hours or sooner."
          },
          {
            "type": "p",
            "text": "Industrial centrifuge manufacturers recommend a major overhaul of the disc centrifuge every 2-3 years."
          }
        ]
      },
      {
        "heading": "How often does the bowl of an industrial centrifuge need to be serviced?",
        "blocks": [
          {
            "type": "p",
            "text": "The specific centrifuge application defines the service interval of this minor bowl service. In other words, processing benign fluids such as lubricating oil could have a period of 3-6 months between minor bowl service. The processing of aggressive chemicals or fluids with abrasive solids requires the bowl service to be performed every 2-3 weeks or sooner."
          }
        ]
      },
      {
        "heading": "Where do I buy replacement parts for an industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "Though disc stack centrifuges are not typical industrial machines, replacement OEM and generic parts are readily available for Alfa Laval centrifuges."
          },
          {
            "type": "p",
            "text": "We carry the complete range of Genuine OEM parts and Aftermarket (generic) parts for Alfa Laval centrifuges."
          },
          {
            "type": "p",
            "text": "Consumable parts such as seals, gaskets, and bearings are not expensive and readily available."
          }
        ]
      }
    ]
  },
  {
    "path": "/industrial-centrifuge-power-and-voltage/",
    "title": "Power and Voltage for an Industrial Centrifuge",
    "sections": [
      {
        "heading": "How much does it cost to run an industrial centrifuge each month?",
        "blocks": [
          {
            "type": "p",
            "text": "The cost of electricity primarily drives the operating costs of a disc stack centrifuge."
          },
          {
            "type": "p",
            "text": "For example, a 20 GPM centrifuge has a 5 kW motor."
          }
        ]
      },
      {
        "heading": "Does an industrial centrifuge run on single phase or three phase power?",
        "blocks": [
          {
            "type": "p",
            "text": "Disc stack centrifuges operate on 3 phase AC motors that operate at 230 volts or 460 volts."
          },
          {
            "type": "p",
            "text": "For customer-specific needs, small disc centrifuges can be modified to be driven by low-voltage, single-phase motors. This adaptation requires centrifuge frame modifications."
          }
        ]
      },
      {
        "heading": "Can I run an industrial centrifuge on 230 volts, or do I need 460 or 480 volts?",
        "blocks": [
          {
            "type": "p",
            "text": "You can run an industrial centrifuge on 230 volts or 460 volts. It has to be three-phase power; see the question above. Single-phase power can be used for small centrifuges. Contact us for details."
          }
        ]
      },
      {
        "heading": "Can I run an industrial centrifuge on 50 Hz power?",
        "blocks": [
          {
            "type": "p",
            "text": "Disc-stack centrifuges for different current frequencies have different gear sets."
          },
          {
            "type": "table",
            "rows": [
              [
                "Operating Frequency Conversion",
                "Adapt to Operating Voltage Frequency (50 or 60 Hz)"
              ],
              [
                "Operating Voltage",
                "230 or 460 VAC - 3-Phase - 60 Hz (50 Hz Available)"
              ]
            ]
          }
        ]
      }
    ]
  },
  {
    "path": "/industrial-centrifuge-noise-safety-and-installation/",
    "title": "Industrial Centrifuge Noise, Safety and Installation",
    "sections": [
      {
        "heading": "Does someone have to stand next to an industrial centrifuge and run it?",
        "blocks": [
          {
            "type": "p",
            "text": "To summarize, though an operator can use the self-cleaning disc stack centrifuge manually, the PLC controller allows the centrifuge to operate automatically without needing an operator with several other valuable features such as alarms, pump operation, etc."
          },
          {
            "type": "p",
            "text": "Also, operator familiarity with automatic centrifuge controls is helpful for smooth centrifuge startup and operations. Therefore, we recommend some basic, hands-on training for the centrifuge operator."
          }
        ]
      },
      {
        "heading": "Is an industrial centrifuge safe to operate?",
        "blocks": [
          {
            "type": "p",
            "text": "Industrial centrifuges are rotating equipment that needs to be operated and maintained to ensure safety."
          },
          {
            "type": "p",
            "text": "The crucial indication of a disc stack centrifuge operating unsafely is excessive vibrations. Immediate stoppage and a thorough investigation of excessive vibrations in disc centrifuges are critical."
          }
        ]
      },
      {
        "heading": "How loud is an industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "Industrial centrifuges generate noise but are not loud as compared to other industrial machinery."
          },
          {
            "type": "p",
            "text": "Alfa Laval prints sound pressure levels of about 62 to 85 dB(A) for its disc stack separators, depending on the model."
          }
        ]
      },
      {
        "heading": "How much floor space does an industrial centrifuge need, and what do I have to hook up (power, air, water)?",
        "blocks": [
          {
            "type": "p",
            "text": "A disc stack centrifuge (self-cleaning type) requires water and electricity to operate. Centrifuge equipped with diverter valves or sludge pumps also requires compressed air to operate."
          },
          {
            "type": "p",
            "text": "The physical size of the centrifuge is proportional to its processing capacity."
          },
          {
            "type": "p",
            "text": "A typical 20 GPM centrifuge skid with the base options is approximately 5 feet by 6 feet by about 6 feet tall and weighs about 3,000 pounds, subject to change."
          }
        ]
      }
    ],
    "closing": {
      "text": "Centrifuges for hazardous areas. Please read more on this page.",
      "href": "/explosion-proof-centrifuge/"
    }
  },
  {
    "path": "/industrial-centrifuge-size-and-capacity/",
    "title": "Size and Capacity of an Industrial Centrifuge",
    "sections": [
      {
        "heading": "How do I know what size industrial centrifuge I need? Will it handle my flow rate on my own oil?",
        "blocks": [
          {
            "type": "p",
            "text": "It is equally important to ask the potential supplier to estimate the process flow rate for your fluid mix."
          },
          {
            "type": "p",
            "text": "The actual capacity of the centrifuge is highly dependent on the physical properties of the process fluid. A specific Alfa Laval centrifuge model has a recommended capacity table of flow rates for liquids of different viscosities."
          }
        ]
      },
      {
        "heading": "How many gallons per minute can an industrial centrifuge clean?",
        "blocks": [
          {
            "type": "p",
            "text": "An industrial disc centrifuge has a capacity range of about 2 GPM to over 100 GPM."
          },
          {
            "type": "p",
            "text": "The actual processing capacity depends on the process fluid and contaminant level."
          }
        ]
      },
      {
        "heading": "Is an industrial centrifuge better than a filter?",
        "blocks": [
          {
            "type": "p",
            "text": "The main advantage of a disc stack centrifuge is that it separates the solids without media use, as in filters. Media use adds to the material and labor cost of using filters. Also, disc stack centrifuges can separate liquids from other immiscible liquids, which is impossible with filters."
          }
        ]
      },
      {
        "heading": "Does the oil have to be heated before it goes into an industrial centrifuge?",
        "blocks": [
          {
            "type": "p",
            "text": "An electric pre-heater is helpful to reduce the viscosity of the process fluids before processing through a centrifuge. Higher temperature reduces viscosity leading to better separation."
          },
          {
            "type": "p",
            "text": "Used oil at ambient temperature is quite viscous and resistant to separation in the centrifuge."
          }
        ]
      }
    ]
  },
  {
    "path": "/industrial-centrifuge-what-it-can-clean/",
    "title": "What an Industrial Centrifuge Can Clean: Used Oil, Diesel, Coolant, Hydraulic Oil, Biodiesel and Wastewater",
    "sections": [
      {
        "heading": "Can an industrial centrifuge clean wastewater that has oil and dirt in it?",
        "blocks": [
          {
            "type": "p",
            "text": "Yes. An industrial centrifuge is designed to separate immiscible fluids, and it can separate industrial wastewater from oil and sediment, the same way it separates regular waste oil from water and sediment."
          }
        ]
      },
      {
        "heading": "Will an industrial centrifuge clean used motor oil (waste oil)?",
        "blocks": [
          {
            "type": "p",
            "text": "A used oil centrifuge needs to be a three-phase centrifuge to separate the water and solid particles simultaneously."
          },
          {
            "type": "p",
            "text": "A used oil centrifuge is very similar to a waste oil centrifuge. Both are three-phase centrifuges capable of separating oil from water and sludge."
          }
        ]
      },
      {
        "heading": "Can an industrial centrifuge take water and dirt out of diesel fuel?",
        "blocks": [
          {
            "type": "p",
            "text": "Rust sediment and sludge from storage tanks contaminate diesel fuel. Condensation in tanks causes water contamination."
          },
          {
            "type": "p",
            "text": "In addition to sludge or solid particles, disc centrifuges also remove water from diesel continuously."
          }
        ]
      },
      {
        "heading": "Can an industrial centrifuge clean machine shop coolant?",
        "blocks": [
          {
            "type": "p",
            "text": "A machining coolant centrifuge is an industrial disc centrifuge that effectively removes tramp oil and sediment from the coolant continuously. It is a mechanical separator that uses centrifugal force to separate water-based coolants from denser metal particles."
          },
          {
            "type": "p",
            "text": "The centrifuge separates the tramp oil and fine sediment without breaking the coolant emulsion."
          }
        ]
      },
      {
        "heading": "Can an industrial centrifuge clean hydraulic oil or lube oil so I can reuse it?",
        "blocks": [
          {
            "type": "p",
            "text": "A hydraulic oil centrifuge separates water and fine solids from hydraulic oil continuously."
          },
          {
            "type": "p",
            "text": "Purified lube oil is desirable for the trouble-free operation of turbines and engines."
          }
        ]
      },
      {
        "heading": "Can an industrial centrifuge separate glycerin from biodiesel?",
        "blocks": [
          {
            "type": "p",
            "text": "Biodiesel centrifuges are standard centrifuges that are specially modified to process biodiesel."
          },
          {
            "type": "p",
            "text": "Given biodiesel's aggressive chemical nature, special elastomers need to be used in the contact areas."
          },
          {
            "type": "p",
            "text": "The centrifugal force spins out the denser glycerin to discharge out the heavy-phase outlet. The lighter biodiesel discharges through the biodiesel chamber outlet."
          }
        ]
      }
    ]
  }
];
