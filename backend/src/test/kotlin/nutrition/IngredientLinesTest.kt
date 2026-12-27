package nutrition

import nutrition.IngredientUnit.*
import kotlin.test.*

class IngredientLinesTest {
    @Test
    fun `lines with a certain quantity are converted exactly`() {
        val lines = mapOf(
            "800 g de pâtes" to IngredientDraft("pâtes", "800", G),
            "250g of flour" to IngredientDraft("flour", "250", G),
            "300 gr de farine" to IngredientDraft("farine", "300", G),
            "200 Grammes de sucre" to IngredientDraft("sucre", "200", G),
            "200 grs de farine" to IngredientDraft("farine", "200", G),
            "250 gm flour" to IngredientDraft("flour", "250", G),
            "250 gms flour" to IngredientDraft("flour", "250", G),
            "2 kgs of potatoes" to IngredientDraft("potatoes", "2", KG),
            "500 mls milk" to IngredientDraft("milk", "500", ML),
            "50 cls de lait" to IngredientDraft("lait", "500", ML),
            "2 dls de lait" to IngredientDraft("lait", "200", ML),
            "2 ltrs milk" to IngredientDraft("milk", "2", L),
            "1,5 kg de bœuf" to IngredientDraft("bœuf", "1.5", KG),
            "2 kilos de pommes" to IngredientDraft("pommes", "2", KG),
            "0,500 kg de riz" to IngredientDraft("riz", "0.5", KG),
            "1.25 kilograms potatoes" to IngredientDraft("potatoes", "1.25", KG),
            "150 ml milk" to IngredientDraft("milk", "150", ML),
            "25 cl de crème fraîche" to IngredientDraft("crème fraîche", "250", ML),
            "2,5 cl de rhum" to IngredientDraft("rhum", "25", ML),
            "2 dl de lait" to IngredientDraft("lait", "200", ML),
            "1 L d'eau" to IngredientDraft("eau", "1", L),
            "1 l d’eau" to IngredientDraft("eau", "1", L),
            "2 litres de l'eau de cuisson" to IngredientDraft("eau de cuisson", "2", L),
            "100 g de la crème" to IngredientDraft("crème", "100", G),
            "50 g du beurre" to IngredientDraft("beurre", "50", G),
            "50 g des noix" to IngredientDraft("noix", "50", G),
            "½ l de lait" to IngredientDraft("lait", "0.5", L),
            "2/3 l de lait" to IngredientDraft("lait", "0.666666", L),
            "1/3 cl de rhum" to IngredientDraft("rhum", "3.333333", ML),
            "250 g de farine T55" to IngredientDraft("farine T55", "250", G),
            "200 g de chocolat à 70 %" to IngredientDraft("chocolat à 70 %", "200", G),
            "1/2 onion" to IngredientDraft("onion", "0.5", COUNT),
            "½ oignon" to IngredientDraft("oignon", "0.5", COUNT),
            "1⁄4 oignon" to IngredientDraft("oignon", "0.25", COUNT),
            "1½ onions" to IngredientDraft("onions", "1.5", COUNT),
            "1 ½ onions" to IngredientDraft("onions", "1.5", COUNT),
            "2 3/4 onions" to IngredientDraft("onions", "2.75", COUNT),
            "1/8 melon" to IngredientDraft("melon", "0.125", COUNT),
            "1/3 oignon" to IngredientDraft("oignon", "0.333333", COUNT),
            "1 2/3 oignons" to IngredientDraft("oignons", "1.666666", COUNT),
            "0.5 onion" to IngredientDraft("onion", "0.5", COUNT),
            "3 œufs" to IngredientDraft("œufs", "3", COUNT),
            "2 gousses d'ail" to IngredientDraft("gousses d'ail", "2", COUNT),
            "2 tranches de l'agneau" to IngredientDraft("tranches de l'agneau", "2", COUNT),
            "6 noix" to IngredientDraft("noix", "6", COUNT),
            "1 noix de coco" to IngredientDraft("noix de coco", "1", COUNT),
            "2 filets de poisson" to IngredientDraft("filets de poisson", "2", COUNT),
            "1 onion, finely chopped" to IngredientDraft("onion, finely chopped", "1", COUNT),
            "  2\u00A0 oignons " to IngredientDraft("oignons", "2", COUNT),
            "999999999 noix" to IngredientDraft("noix", "999999999", COUNT),
            "1 " + "a".repeat(120) to IngredientDraft("a".repeat(120), "1", COUNT),
        )
        assertEquals(lines.toList(), lines.keys.map { it to parseIngredientLine(it) })
    }

    @Test
    fun `lines that need a guess are left for the parent`() {
        val lines = mapOf(
            "no leading number" to listOf("", "sel", "salt to taste", "environ 200 g de farine", "a pinch of salt", "-2 onions", "(2) onions"),
            "no name" to listOf("2", "200 g", "200 g de", "2 "),
            "quantity" to listOf("0 onion", "0 g de sel", "1234567890 noix", "999999999 cl de lait", "0.1234567 kg de sel"),
            "long name" to listOf("1 " + "a".repeat(121), "1 g " + "a".repeat(121), "9".repeat(100_000) + " onions"),
            "range" to listOf("2-3 onions", "2 - 3 onions", "2–3 onions", "2 à 3 oignons", "2 to 3 onions", "2 ou trois oignons",
                "100 g à 150 g de farine", "100-150 g de farine", "100 g ou 150 g de farine"),
            "digit in a count" to listOf("2 x 400 g cans", "2 400 g cans", "1 (14 oz) can tomatoes", "1 can (400g) tomatoes", "1 000 g de farine"),
            "measured name" to listOf("200 g + 50 g de farine", "200 g (7 oz) flour", "200 g/7 oz flour", "200 g de beurre + 50 g pour le moule",
                "1 kg 500 de boeuf", "200 g de farine ou ½ tasse"),
            "thousands" to listOf("1,500 g de farine", "1.500 g de farine", "12,000 noix", "1,234,567 noix"),
            "several parts" to listOf("2/3 carottes", "3/4 onion", "¾ onion"),
            "fraction" to listOf("1/7 onion", "1/9 l de lait", "1/100 l de lait", "2/2 onions", "3/2 onions", "1 5/4 onions", "1/0 onion",
                "0/2 onion", "1/2/3 onions"),
            "French measures" to listOf("2 cuillères à soupe d'huile", "1 cuillerée de sucre", "2 cuil. à soupe d'huile", "1 cuill à café de sel",
                "2 c. à s. d'huile", "1 c.à.c de sel", "1 càs d'huile", "1 cas de sel", "2 CS d'huile", "1 cc de sel", "2 tasses de riz",
                "1 verre de vin", "1 bol de riz", "2 pincées de sel", "1 poignée de noix", "3 gouttes de vanille", "1 trait de citron",
                "1 filet d'huile d'olive", "1 filet de jus de citron", "1 noix de beurre", "2 belles noix de beurre", "1 noisette de beurre",
                "1 demi oignon", "1 demie pomme", "2 tiers de tasse", "1 douzaine d'œufs", "1 pinte de lait"),
            "English measures" to listOf("2 tablespoons of oil", "1 tbsp oil", "2 Tbsp. oil", "1 teaspoon salt", "2 tsps salt", "2 cups flour",
                "1½ cups flour", "1 c flour", "1 T oil", "8 oz flour", "2 ounces cheese", "1 lb beef", "2 lbs beef", "1 pound beef",
                "1 pint milk", "1 quart milk", "1 gallon water", "2 fl oz milk", "1 pinch salt", "2 handfuls spinach", "2 dashes bitters",
                "1 splash wine", "1 drizzle oil", "3 drops vanilla", "1 knob butter", "1 half onion", "2 halves of an onion",
                "1 quarter onion", "1 third onion", "1 dozen eggs", "2 inches ginger"),
            "metric measures" to listOf("500 mg de sel", "2 cm de gingembre", "5 mm ginger", "1 gros litre de lait", "2 g. de sel"),
        )
        assertEquals(emptyMap(), lines.mapValues { (_, texts) -> texts.filter { parseIngredientLine(it) != null } }.filterValues { it.isNotEmpty() })
    }
}
