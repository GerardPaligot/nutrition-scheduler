package nutrition

import kotlin.test.*

class FoodTypesTest {
    @Test
    fun `French and English names go to their type`() {
        val names = mapOf(
            FoodType.PRODUCE to listOf("Carotte", "Carrot", "CAROTTES", "Pomme", "Pomme de terre", "Pommes de terre", "Potatoes", "Tomatoes",
                "Cherries", "Peaches", "Pêches", "Poireaux", "Échalotes", "e\u0301chalote", "Petits pois", "Red pepper", "Gousse d'ail",
                "Garlic cloves", "Haricots verts", "Onion 1767000000000", "Diced vegetables", "Oignons rouges", "Feuilles de menthe", "Eggplant",
                "Clove of garlic", "2 cloves garlic", "Chilli", "Chillies", "Chilies", "Kiwis", "Fresh basil"),
            FoodType.MEAT to listOf("Bœuf haché", "Boeuf hache", "BŒUF", "Ground beef", "Chicken breast", "Blanc de poulet", "Thon à l'huile d'olive",
                "Filet de saumon", "Pâté de campagne", "Fruits de mer", "Anchovies", "Noix de Saint-Jacques",
                "Pâté", "PÂTÉS", "pa\u0302te\u0301", "Pâté de canard", "Pâté de porc", "Pate de campagne", "Meatballs", "Entrecôte", "Filet mignon", "Thon mayonnaise"),
            FoodType.DAIRY to listOf("Lait", "Lait demi-écrémé", "Milk", "Œufs", "Oeuf", "Eggs", "Beurre doux", "Crème fraîche", "Yaourt à la fraise",
                "Strawberry yogurt", "Cream cheese", "Fromage de chèvre", "Lait en poudre", "Buttermilk"),
            FoodType.BAKERY to listOf("Pain", "Pain d'épices", "Garlic bread", "Loaves", "Pâte feuilletée", "Burger buns", "Pain au chocolat",
                "Pies", "Apple pies", "Mince pies", "Cookies", "Corn tortillas"),
            FoodType.GRAINS to listOf("Riz", "Rice", "Pâtes", "Pasta", "Farine de blé", "Corn flour", "Bread flour", "Lentilles", "Pois chiches",
                "Egg noodles", "Haricots rouges", "Couscous", "pates", "Pa\u0302tes", "Tomato pasta", "Egg pasta",
                "Spinach ravioli", "Potato gnocchi"),
            FoodType.CANNED to listOf("Lait de coco", "Coconut milk", "Sauce tomate", "Tomato sauce", "Pasta sauce", "Chicken stock",
                "Bouillon de poulet", "Tomato paste", "Thon en boîte", "Haricots verts en conserve", "Peaches in syrup", "Poires au sirop", "Canned tomatoes", "Tomates pelées",
                "Baked beans", "Passata", "Pasta soup"),
            FoodType.CONDIMENTS to listOf("Sel", "Black pepper", "Huile d'olive", "Olive oil", "White wine vinegar", "Vinaigre de vin",
                "Noix de muscade", "Peanut butter", "Beurre de cacahuète", "Confiture de fraises", "Sirop d'érable", "Garlic powder", "Clous de girofle",
                "Tomato ketchup", "Garlic mayonnaise", "Celery salt", "Cornstarch", "Corn starch", "Potato starch", "Fécule de maïs", "Cornflour",
                "Ground ginger", "Ground coriander", "Dried basil", "Basilic séché", "Dried chillies", "Ground cloves"),
            FoodType.FROZEN to listOf("Petits pois surgelés", "Frozen peas", "Pommes de terre surgelées", "Ice cream", "Crème glacée", "Vanilla ice cream", "Frites"),
            FoodType.DRINKS to listOf("Eau gazeuse", "Jus d'orange", "Apple juice", "Thé", "Mint tea", "Vin blanc", "Almond milk", "Lait d'amande", "Café"),
            FoodType.HOUSEHOLD to listOf("Dish soap", "Liquide vaisselle", "Eau de Javel", "Papier toilette", "Toilet paper", "Éponges",
                "Sel lave-vaisselle", "Dishwasher salt", "Crème solaire", "Tea towel", "Batteries", "Filtres à café",
                "Shampoing", "Shampoing aux œufs", "Nappies", "Detergent"),
            FoodType.OTHER to listOf("Tofu", "Pizza", "Chocolat au lait", "Milk chocolate", "Potato chips", "Tortilla chips", "Pâtée", "Marrons glacés", "Dog food", "Cadeau", "Birthday card",
                "Ricecooker", "123", "牛乳", "", "d'"),
        )
        for ((type, examples) in names) for (name in examples) assertEquals(type, recognizedType(name), name)
    }

    @Test
    fun `every listed name goes to its own type`() {
        for (type in FoodType.entries) for (name in type.names) assertEquals(type, recognizedType(name), name)
    }

    @Test
    fun `a chosen section wins and the groups keep the default order`() {
        assertEquals("Fruit and vegetables", groupOf(null, "Carotte"))
        assertEquals("Other", groupOf("Other", "Carotte"))
        assertEquals("Frozen food", groupOf("FROZEN food", "Carotte"))
        assertEquals("Légumes", groupOf("Légumes", "Carotte"))
        assertEquals(listOf("Fruit and vegetables", "Meat and fish", "Dairy and eggs", "Bakery", "Pasta, rice and grains", "Canned goods and sauces",
            "Spices and condiments", "Frozen food", "Drinks", "Household products", "baby", "Épicerie", "Vegetables", "Other"),
            groupNames(listOf("Vegetables", "other", "Épicerie", "drinks", "baby")))
    }

    @Test
    fun `the ordered groups come first and a new one comes before Other unless Other has a place`() {
        val sections = listOf("Baby")
        val rest = listOf("Fruit and vegetables", "Meat and fish", "Dairy and eggs", "Pasta, rice and grains", "Canned goods and sauces",
            "Spices and condiments", "Frozen food", "Drinks", "Household products")
        assertEquals(listOf("Bakery") + rest + "Baby" + "Other", groupNames(sections, listOf("bakery")))
        assertEquals(listOf("Baby", "Bakery") + rest + "Other", groupNames(sections, listOf("baby", "bakery")))
        assertEquals(listOf("Other", "Bakery") + rest + "Baby", groupNames(sections, listOf("other", "bakery")))
        assertEquals(groupNames(sections), groupNames(sections, listOf("no longer used")))
    }
}
